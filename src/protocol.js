// Protocolo de mensajes de lobby/room sobre el transporte Dotrino.
//
// Una sola conexión al proxy puede ser compartida por varias apps del
// ecosistema (messenger, varios juegos a la vez). Por eso TODO mensaje de esta
// librería viaja en un sobre namespaced que se puede demultiplexar por
// (gameId, roomId) y descartar lo ajeno sin ambigüedad.
//
// El proxy auto-parsea los strings JSON: send(obj) llega al receptor como
// objeto ya parseado en el callback 'message'. Aprovechamos eso enviando el
// sobre como objeto plano. Evitamos el campo `t` a nivel raíz porque el
// cliente lo reserva para señalización WebRTC (parsed.t === '__cc_rtc__').

/** Marca de versión del sobre. */
export const ENVELOPE_TAG = 1

/** Tipos de mensaje (campo `k` = kind). */
export const K = {
  // ── guest → host ─────────────────────────────────────────────
  HELLO: 'hello',           // { pubkey?, name? }  entrar + pedir estado
  REQUEST_STATE: 'reqstate', // {}  resync explícito
  SEAT_TAKE: 'seat.take',   // { seat }
  SEAT_LEAVE: 'seat.leave', // {}
  READY: 'ready',           // { ready:boolean }
  SPECTATE: 'spectate',     // {}
  ACTION: 'action',         // { action }  jugada de juego (al motor)
  CHAT: 'chat',             // { text }
  RELAY: 'relay',           // { data }  mensaje opaco (room.send sin motor)
  VERIFY_RESP: 'verify.resp', // { nonce, publickey, signature, encryptionPubkey? }
  RECEIPT_SIGN: 'receipt.sign', // { receiptId, sig }  segunda firma del recibo
  RATING_QUERY: 'rep.query', // { queryId, subject }
  RATING_REPLY: 'rep.reply', // { queryId, subject, mine, endorsements }
  INFO_REQUEST: 'info.req',  // {}  discovery: pedir resumen de la sala
  PING: 'ping',             // { ts }  heartbeat de presencia
  INVITE: 'invite',         // { roomId, name, from, fromName }  invitación (sellada, por pubkey)
  HOST_REKEY: 'host.rekey', // { oldRoomId, newRoomId, hostPubkey }  el host reconectó con token nuevo

  // ── host → guest(s) ──────────────────────────────────────────
  STATE: 'state',           // snapshot completo personalizado por asiento
  EVENT: 'event',           // { event, data }  eventos laterales (chat, started, ended, rejected)
  INFO: 'info',             // { summary }  respuesta de discovery
  VERIFY_CHALLENGE: 'verify.challenge', // { nonce }
  RECEIPT_OFFER: 'receipt.offer', // { receiptId, receipt }  mitad a co-firmar
  RESULT_OFFER: 'result.offer', // { resultId, data:{op:'result',gameId,a,b,winner,ts}, sigA }  resultado a co-firmar
  RESULT_SIGN: 'result.sign',   // { resultId, sig }  segunda firma del resultado (para ELO)
  KICKED: 'kicked',         // { reason }
  PONG: 'pong',             // { ts }

  // ── emisión (broadcast.js): uno emite, los demás miran ───────
  WATCH: 'bcast.watch',     // quien mira → emisor { secret, at? }  quiero mirar (y sigo aquí)
  BCAST: 'bcast.state',     // emisor → quien mira { payload:{v,g,k,at,seq,state}, signature }
  BCAST_DENIED: 'bcast.denied' // emisor → quien mira { reason:'bad-secret'|'full' }
}

/**
 * DE ESTA LIBRERÍA NO SALE NADA SIN SELLAR (CONVENCIONES §4.1).
 *
 * Sellar exige la llave de cifrado del otro, y el pilar la averigua por su PUBLICKEY.
 * Pero el proxio entrega por TOKEN, y un token no dice de quién es: del canal de
 * descubrimiento solo salen tokens. Ese hueco —el que dejaba a una sala de desconocidos
 * hablando en claro— lo cierra el TRANSPORTE, no esta librería: `helloTo` de
 * `@dotrino/proxy-client` (≥ 0.22.0) es una trama de control, hermana de la señalización
 * de WebRTC, que dice «este token es esta identidad» y lleva solo una llave pública —la
 * misma que el proxio ya tiene atada a esa conexión desde `identify`—. No sube a la app y
 * `requireSealed` no la ve pasar.
 *
 * Aquí se usa y no se reimplementa: el lobby saluda, espera a saber con quién habla, y a
 * partir de ahí TODO va sellado. Si alguna vez te encuentras escribiendo un mensaje de
 * presentación en este protocolo, eso es del transporte.
 */

/**
 * NODO DUEÑO DE LOS CANALES.
 *
 * Un canal del proxio lleva delante el id del nodo que lo hospeda
 * (`<id de 12>/loquesea`). Ese nodo guarda la membresía y los demás le pasan las
 * operaciones. Sin ese prefijo, cada proxio tiene su propia copia del canal.
 *
 * Los dos canales del lobby resuelven su dueño de forma distinta, y la razón es
 * que uno tiene dueño natural y el otro no:
 *
 *   · LA SALA lo tiene: vive en el proxio de quien la abrió, y eso se LEE del
 *     propio `roomId` (que es la instancia del host y lleva su id delante). Nadie
 *     lo declara ni lo acuerda.
 *
 *   · EL DESCUBRIMIENTO no: es un nombre global del ecosistema y no lo crea
 *     nadie en particular. Poner el id del primero que llegue no sirve — el
 *     segundo host, en otro proxio, crearía otro canal y volverían a ser dos
 *     listas.
 *
 * Para el descubrimiento se eligió NO designar un árbitro: **cada proxio tiene su
 * lista y quien busca pregunta en todos**. Se publica en uno, se lee de varios.
 * Así no hay punto único de fallo (si un nodo no contesta, se ven las salas de
 * los demás) ni nadie que decida dónde vive la lista del ecosistema. El costo es
 * una consulta por nodo, y lo paga el CLIENTE —no el servidor— así que no
 * reaparece el fan-out en el proxio, que ya habíamos descartado.
 */
const NODE_ID_LEN = 12
// Comprueba la FORMA, no el alfabeto exacto, y es a propósito: el alfabeto lo
// decide el proxio (que excluye los caracteres confundibles) y esta librería no
// tiene por qué llevar una copia que se desincronice. Un id con un símbolo que
// el proxio no emite simplemente no va a coincidir con ningún nodo.
/**
 * @param {unknown} s
 * @returns {boolean}
 */
export const isNodeId = (s) => new RegExp(`^[1-9A-Z]{${NODE_ID_LEN}}$`).test(String(s || ''))

/**
 * @param {string | null} prefix
 * @param {string} name
 */
const withNode = (prefix, name) => (prefix ? `${prefix}/${name}` : name)

/**
 * Canal de descubrimiento de un juego EN UN NODO concreto.
 * Sin `nodeId` (proxio sin identidad, o dev) devuelve el nombre pelado, que el
 * servidor trata como canal local — el comportamiento de siempre.
 */
export const discoveryChannel = (/** @type {string} */ gameId, /** @type {string | null | undefined} */ nodeId) =>
  withNode(isNodeId(nodeId) ? /** @type {string} */ (nodeId) : null, `cclobby/${gameId}`)

/**
 * El canal donde se ANUNCIA: el del proxio al que está conectado `transport`.
 * Lo usan Lobby y Room; una sola copia para que no digan cosas distintas.
 */
export const ownDiscoveryChannel = (/** @type {string} */ gameId, /** @type {{ node?: string | null, client?: { node?: string | null } | null } | null | undefined} */ transport) =>
  discoveryChannel(gameId, (transport && (transport.node || (transport.client && transport.client.node))) || null)

/**
 * Todos los canales de descubrimiento a consultar: el del propio proxio y el de
 * cada nodo que conozca. Se deduplica y se deja el propio PRIMERO, porque es el
 * que va a contestar más rápido y el que se usa para publicar.
 */
/**
 * @param {string} gameId
 * @param {string[]} [nodeIds]
 * @returns {string[]}
 */
export function discoveryChannels (gameId, nodeIds = []) {
  const ids = nodeIds.filter((n, i, a) => isNodeId(n) && a.indexOf(n) === i)
  if (!ids.length) return [`cclobby/${gameId}`]
  return ids.map((id) => discoveryChannel(gameId, id))
}

/**
 * Canal de presencia de una sala concreta (host + guests publican aquí).
 *
 * Vive en el proxio DEL HOST, que se lee del propio `roomId`: el roomId es la
 * instancia del host y las instancias llevan delante el prefijo de su nodo. Así
 * la sala se hospeda donde está quien la abrió, sin que nadie tenga que
 * declararlo ni acordarlo.
 */
export const roomChannel = (/** @type {string} */ gameId, /** @type {string} */ roomId) => {
  const id = String(roomId || '').slice(0, NODE_ID_LEN)
  return withNode(isNodeId(id) ? id : null, `ccroom/${gameId}/${roomId}`)
}

/**
 * Canal de una emisión (broadcast.js). Solo el emisor se publica en él; quien mira lo
 * OBSERVA (`watch`) y no sale en la lista. Como la sala, vive en el proxio que dice el
 * prefijo de la clave — que es estable, así que el emisor vuelve al mismo canal aunque
 * reconecte por otro nodo.
 */
export const broadcastChannel = (/** @type {string} */ gameId, /** @type {string} */ key) => {
  const id = String(key || '').slice(0, NODE_ID_LEN)
  return withNode(isNodeId(id) ? id : null, `ccbcast/${gameId}/${key}`)
}

/**
 * Construye un sobre.
 * @param {string} gameId
 * @param {string} roomId
 * @param {string} kind  uno de K
 * @param {any} [data]  lo que lleva el mensaje: su forma la dice `kind` (ver `K`)
 * @param {number} [seq]  número de secuencia autoritativo (host→guest)
 * @returns {import('./types.js').Envelope}
 */
export function envelope (gameId, roomId, kind, data, seq) {
  /** @type {import('./types.js').Envelope} */
  const env = { __ccl: ENVELOPE_TAG, g: gameId, r: roomId, k: kind, d: data || {} }
  if (typeof seq === 'number') env.s = seq
  return env
}

/**
 * ¿Es un mensaje de esta librería? El callback 'message' del proxy entrega el
 * payload ya parseado cuando era JSON; aceptamos también un string JSON por las
 * dudas (otros transportes / WebRTC).
 * @param {unknown} payload  lo que llegó, sin validar
 * @returns {null | import('./types.js').ParsedEnvelope}
 */
export function parseEnvelope (payload) {
  /** @type {any} */  // lo que llegó: se comprueba aquí abajo antes de leerlo
  let obj = payload
  if (typeof payload === 'string') {
    try { obj = JSON.parse(payload) } catch (_) { return null }
  }
  if (!obj || typeof obj !== 'object' || obj.__ccl !== ENVELOPE_TAG) return null
  if (typeof obj.k !== 'string') return null
  return { g: obj.g, r: obj.r, k: obj.k, d: obj.d || {}, s: typeof obj.s === 'number' ? obj.s : null }
}
