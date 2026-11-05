// Lobby: capa de descubrimiento + matchmaking sobre los canales del proxy.
// Crea/lista/une salas de un juego, hace partida rápida (quickMatch) filtrando
// por reputación, e invita contactos por pubkey (cola offline).

import { Emitter, normalizeSeats, errorWithCode } from './util.js'
import { K, envelope, discoveryChannels, ownDiscoveryChannel } from './protocol.js'
import { Transport } from './transport.js'
import { Room, STATUS } from './room.js'
import { Broadcast, newBroadcastRef } from './broadcast.js'
import { createRepGate, rankRooms } from './reputation.js'

/**
 * @typedef {import('./types.js').LobbyConfig} LobbyConfig
 * @typedef {import('./types.js').RoomSummary} RoomSummary
 * @typedef {import('./types.js').BroadcastRef} BroadcastRef
 */

export class Lobby extends Emitter {
  /**
   * @param {{ transport: Transport, gameId: string, config: LobbyConfig }} o
   */
  constructor ({ transport, gameId, config }) {
    super()
    this.transport = transport
    this.gameId = gameId
    this.config = config
    this.identity = config.identity || null
    this.reputation = config.reputation || null
    this.myPubkey = (this.identity && this.identity.me && this.identity.me.publickey) || null
    this._gate = createRepGate(this.reputation, config.matchmaking || {})
    /** @type {Set<Room>} */
    this._rooms = new Set()
    /** @type {Set<Broadcast>} */
    this._broadcasts = new Set()
    /** @type {((from: string, summary: RoomSummary | undefined) => void) | null} */
    this._infoCollector = null
    this._wire()
  }

  _wire () {
    this.transport.subscribe(this.gameId, (from, env) => {
      if (env.k === K.INFO) { if (this._infoCollector) this._infoCollector(from, env.d && env.d.summary) }
      else if (env.k === K.INVITE) this.emit('invite', { from, ...(env.d || {}) })
    })
    // Hay un canal de descubrimiento POR NODO (ver protocol.js): el
    // descubrimiento no tiene dueño natural, así que en vez de designar un nodo
    // árbitro se publica en el propio y se lee de todos.
    const isDiscovery = (/** @type {string} */ channel) => this._discoveryChannels().includes(channel)
    // Descubrimiento en vivo: requiere observar el canal (watch) para recibir
    // estos eventos sin publicarnos como sala. Si el proxy no soporta watch,
    // _watchDiscovery degrada a no-op y la app sigue con su polling de respaldo.
    this.transport.on('channel_joined', (/** @type {string} */ channel, /** @type {string} */ token) => { if (isDiscovery(channel) && token !== this.transport.token) this.emit('rooms-changed', { type: 'joined', token }) })
    this.transport.on('channel_left', (/** @type {string} */ channel, /** @type {string} */ token) => { if (isDiscovery(channel)) this.emit('rooms-changed', { type: 'left', token }) })
    this.transport.on('peer_disconnected', (/** @type {string} */ token, /** @type {string | null} */ channel) => { if (!channel || isDiscovery(channel)) this.emit('rooms-changed', { type: 'left', token }) })
    this.transport.on('reconnect', () => this._watchDiscovery())
    this._watchDiscovery()
  }

  /** Los nodos que conoce el proxio al que estamos conectados (él incluido). */
  /** @returns {string[]} */
  _knownNodes () {
    // `client` es de transportes ajenos (las pruebas); el nuestro expone `knownNodes`.
    const t = /** @type {Transport & { client?: { knownNodes?: string[] } }} */ (this.transport)
    return (t && (t.knownNodes || (t.client && t.client.knownNodes))) || []
  }

  /** Un canal de descubrimiento por nodo conocido. */
  _discoveryChannels () {
    return discoveryChannels(this.gameId, this._knownNodes())
  }

  /** El canal donde ANUNCIAMOS: el del proxio al que estamos conectados. */
  _myDiscoveryChannel () {
    return ownDiscoveryChannel(this.gameId, this.transport)
  }

  // Observar los canales de descubrimiento para recibir altas/bajas de salas en
  // vivo (proxy ≥ 0.6.2). Fire-and-forget: no bloquea ni rompe si no está
  // soportado. Son N canales, uno por nodo conocido — hoy dos.
  _watchDiscovery () {
    for (const ch of this._discoveryChannels()) {
      try { this.transport.watch(ch) } catch (_) {}
    }
  }

  // ── Crear / unir ────────────────────────────────────────────────

  /**
   * Crear una sala (sos host).
   * @param {import('./types.js').CreateRoomOptions & { hostPubkey?: string }} [opts]
   * @returns {Promise<Room>}
   */
  async createRoom (opts = {}) {
    await this.transport.connect()
    // Tras `connect()` hay token: es el id de la sala.
    const room = new Room({ transport: this.transport, gameId: this.gameId, roomId: /** @type {string} */ (this.transport.token), role: 'host', config: this._roomConfig(opts) })
    this._track(room)
    await room._startAsHost()
    return room
  }

  /**
   * Unirse a una sala existente por su roomId (== token del host).
   *
   * `opts.hostPubkey` es la identidad del host, y con ella el saludo ya sale sellado
   * desde el primer mensaje. Viene en el resumen de `listRooms` (`hostPubkey`) y en la
   * invitación (`from`). Si no se pasa, se lo pregunta al saludo del transporte
   * (`helloTo`) — un enlace compartido solo trae el token, y un token no dice de quién es.
   * @param {string} roomId
   * @param {import('./types.js').JoinRoomOptions & import('./types.js').CreateRoomOptions} [opts]
   * @returns {Promise<Room>}
   */
  async joinRoom (roomId, opts = {}) {
    await this.transport.connect()
    const room = new Room({ transport: this.transport, gameId: this.gameId, roomId, role: 'guest', config: this._roomConfig(opts) })
    this._track(room)
    await room._joinAsGuest()
    return room
  }

  // ── Emisión: uno emite, los demás miran (broadcast.js) ─────────

  /**
   * Emitir en vivo, solo lectura para los demás. `opts.ref` retoma una emisión anterior
   * con la misma clave y el mismo secreto: así el enlace que ya se compartió sigue
   * sirviendo tras recargar. Sin `ref` se crea una nueva (`broadcast.ref` la devuelve).
   * @param {{ ref?: { key: string, secret: string }, maxViewers?: number }} [opts]
   */
  async openBroadcast (opts = {}) {
    await this.transport.connect()
    const ref = opts.ref || newBroadcastRef(this.transport.node)
    if (!ref.key || !ref.secret) throw errorWithCode('[lobby] openBroadcast: incomplete ref', 'bad-ref')
    const b = new Broadcast({ transport: this.transport, gameId: this.gameId, role: 'host', ref, identity: this.identity, maxViewers: opts.maxViewers })
    this._trackBroadcast(b)
    return b._startAsHost()
  }

  /**
   * Mirar una emisión con la referencia del enlace (`decodeBroadcastRef`): clave, secreto
   * y llave del emisor. Solo se aceptan estados firmados por esa llave.
   * @param {{ key: string, secret: string, hostPubkey: string }} ref
   */
  async watchBroadcast (ref) {
    if (!ref || !ref.key || !ref.secret || !ref.hostPubkey) {
      throw errorWithCode('[lobby] watchBroadcast: incomplete ref', 'bad-ref')
    }
    await this.transport.connect()
    const b = new Broadcast({ transport: this.transport, gameId: this.gameId, role: 'viewer', ref, identity: this.identity })
    this._trackBroadcast(b)
    return b._startAsViewer()
  }

  /** @param {Broadcast} b */
  _trackBroadcast (b) { this._broadcasts.add(b); b.on('closed', () => this._broadcasts.delete(b)) }

  // ── Descubrimiento ──────────────────────────────────────────────

  /**
   * Lista salas abiertas: enumera el canal de descubrimiento y pide un resumen
   * (INFO) a cada host; enriquece y ordena por reputación/contactos.
   * @param {object} [opts]
   * @param {number} [opts.timeout=1500] ventana para recolectar respuestas INFO
   * @param {boolean} [opts.enrich=true] añadir reputación + flag de contacto y ordenar
   * @returns {Promise<RoomSummary[]>}
   */
  async listRooms (opts = {}) {
    await this.transport.connect()
    const timeout = opts.timeout || 1500
    // Se pregunta en CADA nodo y se mezcla. Un nodo que no conteste no rompe la
    // lista: se ven las salas de los demás, que es justo lo que se gana al no
    // tener un nodo árbitro.
    const lists = await Promise.all(this._discoveryChannels().map(
      (ch) => this.transport.list(ch).catch(() => /** @type {string[]} */ ([]))
    ))
    const tokens = [...new Set(lists.flat())]
    const others = tokens.filter(t => t && t !== this.transport.token)
    const summaries = await this._gatherInfo(others, timeout)
    if (opts.enrich === false) return summaries
    const contacts = await this._contactSet()
    return rankRooms(summaries, { reputation: this.reputation, contacts, preferContacts: (this.config.matchmaking || {}).preferContacts !== false })
  }

  /**
   * @param {string[]} tokens
   * @param {number} timeout
   * @returns {Promise<RoomSummary[]>}
   */
  _gatherInfo (tokens, timeout) {
    return new Promise((resolve) => {
      /** @type {Map<string, RoomSummary>} */
      const got = new Map()
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null
      // Ordenado por token: el orden de llegada de las respuestas es una carrera
      // de red y cambia en cada pasada; quien liste tiene que ver siempre lo mismo.
      const done = () => { if (timer) clearTimeout(timer); this._infoCollector = null; resolve([...got.values()].sort((a, b) => String(a.roomId || '').localeCompare(String(b.roomId || '')))) }
      if (!tokens.length) return done()
      this._infoCollector = (from, summary) => { if (summary) got.set(from, summary); if (got.size >= tokens.length) done() }
      for (const t of tokens) this._askInfo(t)
      timer = setTimeout(done, timeout)
      if (timer.unref) timer.unref()
    })
  }

  // ── Matchmaking ─────────────────────────────────────────────────

  /**
   * Partida rápida: une la mejor sala compatible (con asiento libre, esperando y
   * que pase el gate de reputación); si no hay, crea una y espera oponente.
   * Devuelve el Room (mirá room.isHost). Para auto-sentarte dejá autoSeat=true.
   * @param {import('./types.js').QuickMatchOptions} [opts]
   * @returns {Promise<Room>}
   */
  async quickMatch (opts = {}) {
    const rooms = await this.listRooms({ timeout: opts.timeout || 1500 })
    for (const r of rooms) {
      if (r.status !== STATUS.WAITING || !(r.openSeats > 0)) continue
      const verdict = await this._gate(/** @type {string} */ (r.hostPubkey))
      if (!verdict.ok) continue
      const room = await this.joinRoom(r.roomId, { ...opts, hostPubkey: r.hostPubkey || opts.hostPubkey })
      if (opts.autoSeat !== false) this._autoSeat(room, opts.seat)
      return room
    }
    const room = await this.createRoom(opts)
    if (opts.autoSeat !== false) room.takeSeat(opts.seat)
    return room
  }

  // Toma asiento; el host encola la intención hasta verificar (pendingSeat), así
  // que con un envío basta. Reintenta acotado sólo si seguimos sin asiento.
  /**
   * @param {Room} room
   * @param {string} [seat]
   */
  _autoSeat (room, seat) {
    if (room.mySeat) return
    room.takeSeat(seat)
    let tries = 0
    const off = room.on('update', () => {
      if (room.mySeat || tries >= 3) { off(); return }
      tries++
      room.takeSeat(seat)
    })
  }

  // ── Invitaciones / contactos ────────────────────────────────────

  /**
   * Invitar a un contacto (por pubkey) a una sala. Usa la cola offline 24 h.
   *
   * VA SELLADA: lleva el nombre de la sala y el apodo de quien invita, o sea contenido
   * del usuario, y por el camino de pubkey eso lo leía quien opera el proxio. Devuelve
   * la promesa del envío — si no se puede sellar, falla con su `code` en vez de salir
   * en claro.
   * @param {string} pubkey
   * @param {{ roomId?: string, name?: string }} [opts]
   * @returns {Promise<void>}
   */
  inviteContact (pubkey, { roomId, name } = {}) {
    // Sin `roomId` se invita a la sala propia, que se llama como mi token.
    const rid = roomId || /** @type {string} */ (this.transport.token)
    const env = envelope(this.gameId, rid, K.INVITE, { roomId: rid, name: name || null, from: this.myPubkey, fromName: (this.identity && this.identity.me && this.identity.me.nickname) || null })
    return this.transport.sendSealedByPubkey(pubkey, env)
  }

  /**
   * Contactos del vault (compartidos entre apps del ecosistema).
   * @returns {Promise<Array<{ publickey: string, nickname?: string }>>}
   */
  async listContacts () {
    if (!this.identity || !this.identity.listContacts) return []
    try { return await this.identity.listContacts() } catch (_) { return [] }
  }

  async _contactSet () {
    const list = await this.listContacts()
    return new Set(list.map(c => c.publickey).filter(Boolean))
  }

  /**
   * Reputación ponderada de una pubkey (para badges en la UI del lobby).
   * @param {string} pubkey
   */
  async reputationOf (pubkey) {
    if (!this.reputation) return null
    try { return await this.reputation.reputationOf(pubkey) } catch (_) { return null }
  }

  // ── Limpieza ────────────────────────────────────────────────────

  /** Salas activas creadas/unidas por este lobby. */
  /** @returns {Room[]} */
  get rooms () { return [...this._rooms] }

  async destroy () {
    for (const room of this._rooms) { try { await room.leave() } catch (_) {} }
    this._rooms.clear()
    for (const b of [...this._broadcasts]) { try { await b.close() } catch (_) {} }
    this._broadcasts.clear()
    this.removeAllListeners()
  }

  // ── Internos ────────────────────────────────────────────────────

  /** @param {Room} room */
  _track (room) { this._rooms.add(room); room.on('left', () => this._rooms.delete(room)) }

  /**
   * @param {{ name?: string, hostPubkey?: string | null, playerName?: string, seed?: number | string }} opts
   * @returns {import('./types.js').RoomConfig}
   */
  _roomConfig (opts) {
    return {
      seats: this.config.seats,
      engineSpec: this.config.engineSpec || null,
      allowSpectators: this.config.allowSpectators !== false,
      maxSpectators: this.config.maxSpectators ?? 50,
      start: this.config.start || 'ready',
      onSeatVacated: this.config.onSeatVacated || 'pause',
      onHostLost: this.config.onHostLost || 'end',
      disconnectGraceMs: this.config.disconnectGraceMs ?? 45000,
      requireVerify: this.config.requireVerify !== false,
      gate: this._gate,
      identity: this.identity,
      reputation: this.reputation,
      name: opts.name || null,
      hostPubkey: opts.hostPubkey || null,
      playerName: opts.playerName || this.config.playerName || null,
      seed: opts.seed ?? this.config.seed,
      // Indicador derivado a co-firmar al terminar (default ELO, scope=gameId).
      resultIndicator: this.config.resultIndicator || 'elo',
      resultScope: this.config.resultScope || this.gameId
    }
  }

  /**
   * PREGUNTAR POR UNA SALA, sellado. Del canal de descubrimiento solo salen tokens, así
   * que primero se saluda —el saludo es del TRANSPORTE y solo lleva llaves públicas— y
   * cuando el host dice quién es se le pregunta ya sellado. El resumen que contesta
   * lleva el nombre de la sala y los apodos de quienes están dentro.
   * @param {string} token
   */
  async _askInfo (token) {
    try {
      await this.transport.peerIdentity(token, { timeout: 1200 })
      await this.transport.sendSealedTo(token, envelope(this.gameId, token, K.INFO_REQUEST, {}))
    } catch (thrown) {
      const e = /** @type {Error & { code?: string } | undefined} */ (thrown)
      // Por `code`: `no-peer-identity` (no contestó al saludo) no es lo mismo que
      // `no-encpub` (es viejo y no anuncia llave) ni que un fallo de red.
      console.warn(`[lobby] could not ask ${token} about its room (${e && e.code}):`, e && e.message)
    }
  }
}

/**
 * Punto de entrada principal: crea (si hace falta) el transporte, lo conecta e
 * identifica con el vault, y devuelve un Lobby listo para el juego dado.
 *
 * Las opciones, en `CreateLobbyOptions` (types.d.ts): `gameId` (obligatorio), `seats`
 * (['white','black'] o { min, max }), `engine`, `identity`, `reputation`, `proxy`, `url`,
 * `start` ('ready' | 'full' | 'manual'), `onSeatVacated`, `matchmaking`…
 * @param {Partial<import('./types.js').CreateLobbyOptions>} [opts]  sin `gameId`, lanza
 * @returns {Promise<Lobby>}
 */
export async function createLobby (opts = {}) {
  if (!opts.gameId) throw new Error('[lobby] createLobby: missing gameId')
  // Uno ya hecho (`opts.transport`) es un `Transport` de esta librería o algo con su forma
  // (las pruebas); el tipo público solo describe su parte pública.
  const transport = /** @type {Transport} */ (opts.transport || new Transport({ proxy: opts.proxy, identity: opts.identity, url: opts.url }))
  await transport.connect()
  const identity = transport.identity || opts.identity || null
  // SIN IDENTIDAD NO SE JUEGA, y se dice aquí en vez de a la mitad de una partida.
  // Todo lo dirigido va sellado (CONVENCIONES §4.1) y sellar es sellar A ALGUIEN: sin
  // identidad no hay a quién, ni nadie puede sellarnos a nosotros. Antes se degradaba
  // y la sala funcionaba en claro; eso es justo lo que esto cierra.
  if (!identity || !identity.me || !identity.me.publickey) {
    throw errorWithCode('[lobby] createLobby: no identity — nothing can be sealed', 'no-identity')
  }
  const config = {
    seats: normalizeSeats(opts.seats || { min: 2, max: 2 }),
    engineSpec: opts.engine || null,
    allowSpectators: opts.allowSpectators,
    maxSpectators: opts.maxSpectators,
    start: opts.start,
    onSeatVacated: opts.onSeatVacated,
    onHostLost: opts.onHostLost,
    disconnectGraceMs: opts.disconnectGraceMs,
    requireVerify: opts.requireVerify,
    identity,
    reputation: opts.reputation || null,
    matchmaking: opts.matchmaking || {},
    playerName: opts.playerName || null,
    seed: opts.seed,
    resultIndicator: opts.resultIndicator || 'elo',
    resultScope: opts.resultScope || null
  }
  return new Lobby({ transport, gameId: opts.gameId, config })
}
