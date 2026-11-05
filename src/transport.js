// Transporte de lobby: una sola conexión al proxy Dotrino, reutilizable por
// todas las salas/juegos de la app. Encapsula connect + identify (firmado por el
// vault), canales, envío y el demux de mensajes namespaced por gameId.
//
// NO abre una conexión nueva si ya hay una: usa el singleton del proxy-client,
// igual que el messenger. La identidad de red coincide con la de firma (identify
// con sobre firmado por id.signData), lo que habilita la cola offline.
//
// ─────────────────────────────────────────────────────────────────────────────
// TODO LO DIRIGIDO VA SELLADO (CONVENCIONES §4.1)
//
// El proxio NO cifra: `send`/`sendByPubkey` serializan el payload y lo mandan tal
// cual, así que el chat, las jugadas y los nombres de los jugadores los leía quien
// opera el proxio — y el de producción corre en un VPS alquilado.
//
// Por eso esta clase NO EXPONE NINGÚN ENVÍO EN CLARO. Solo hay dos salidas:
//   · `sendSealedTo(token, env, peerPubkey)` — lo de la sala, por token
//   · `sendSealedByPubkey(pubkeys, env)`     — invitaciones y re-clave, por pubkey
//
// Y el cliente arranca con `requireSealed: true`, que corta en las DOS direcciones:
// sellar solo de salida no sirve de nada, porque quien acepta texto en claro se salta
// el sellado entero y cualquiera podría colar una jugada falsa sin haber leído nunca
// nada.
//
// Para sellarle a un token hay que saber de quién es, y eso lo resuelve el TRANSPORTE
// con su saludo (`helloTo`, pilar ≥ 0.22.0): una trama de control que lleva solo una
// llave pública y no sube a la app. Aquí se usa; no se reimplementa.
// ─────────────────────────────────────────────────────────────────────────────

import { Emitter, errorWithCode } from './util.js'
import { parseEnvelope } from './protocol.js'

/**
 * La MARCA de nuestros sobres (`identitySealing`). Las dos puntas son esta misma
 * librería, así que es fija: cambiarla es dejar de abrir lo de la versión anterior.
 */
const SEAL_APP = 'dotrino-lobby'

/**
 * @typedef {import('./types.js').LobbyProxy} LobbyProxy
 * @typedef {import('./types.js').LobbyIdentity} LobbyIdentity
 * @typedef {import('./types.js').SubscribeFn} SubscribeFn
 */

/** @type {typeof import('@dotrino/proxy-client') | null} */
let _proxyModule = null
/** @type {(() => Promise<LobbyIdentity>) | null} */
let _defaultIdentityConnect = null

// Carga perezosa de los paquetes del ecosistema (peer deps). Permite testear con
// transportes inyectados sin requerir los paquetes instalados.
async function loadProxyModule () {
  if (_proxyModule) return _proxyModule
  _proxyModule = await import('@dotrino/proxy-client')
  return _proxyModule
}
async function loadIdentity () {
  if (_defaultIdentityConnect) return _defaultIdentityConnect
  const mod = await import('@dotrino/identity')
  const connect = /** @type {() => Promise<LobbyIdentity>} */ (/** @type {unknown} */ (mod.Identity.connect.bind(mod.Identity)))
  _defaultIdentityConnect = connect
  return connect
}

/** Error con `code`: los fallos se comprueban por el código, nunca por la frase. */
export class Transport extends Emitter {
  /**
   * @param {object} [opts]
   * @param {LobbyProxy | null} [opts.proxy]    cliente proxy ya creado (si no, se usa el singleton)
   * @param {LobbyIdentity | null} [opts.identity] instancia de Identity ya conectada (para identify/firmas)
   * @param {string | null} [opts.url]      URL del proxy
   */
  constructor (opts = {}) {
    super()
    /** @type {LobbyProxy | null} */
    this.proxy = opts.proxy || null
    /** @type {LobbyIdentity | null} */
    this.identity = opts.identity || null
    this.url = opts.url || null
    this._ready = false
    this._wired = false
    /** @type {Promise<string | null> | null} */
    this._connecting = null
    /** @type {string | null} */
    this._myEncPub = null
    /** @type {Map<string, Set<SubscribeFn>>} */
    this._subs = new Map() // gameId → Set<fn(from, env, meta)>
  }

  /**
   * El cliente del proxio, para lo que solo se llama con él puesto (tras `connect()`, o porque
   * se pasó al crear). Sin él, la llamada lanza como siempre: el tipo solo quita el `null`.
   * @returns {LobbyProxy}
   */
  get _px () { return /** @type {LobbyProxy} */ (this.proxy) }
  /**
   * La identidad, con la misma salvedad que `_px`.
   * @returns {LobbyIdentity}
   */
  get _id () { return /** @type {LobbyIdentity} */ (this.identity) }

  /** @returns {string | null} */
  get token () { return this.proxy ? this.proxy.token : null }
  /** Id del proxio al que estamos conectados (12 chars, derivado de su llave). */
  get node () { return this.proxy ? (this.proxy.node || null) : null }
  /** Ese proxio + los que conoce. Es a quiénes se les pregunta por salas. */
  /** @returns {string[]} */
  get knownNodes () { return (this.proxy && this.proxy.knownNodes) || [] }
  get isReady () { return this._ready && !!this.token }
  /** Mi llave de cifrado (la pública): con ella me sellan los demás. */
  get myEncPub () { return this._myEncPub }

  /**
   * Conecta (si hace falta) e identifica con el vault. Idempotente.
   * @returns {Promise<string | null>}  mi token
   */
  async connect () {
    if (this.isReady) return this.token
    if (this._connecting) return this._connecting
    this._connecting = (async () => {
      const mod = await loadProxyModule()
      if (!this.proxy) {
        this.proxy = /** @type {LobbyProxy} */ (mod.getWebSocketProxyClient(this.url ? { url: this.url } : undefined))
      }
      const proxy = this.proxy
      if (this.url && proxy.updateConfig) proxy.updateConfig({ url: this.url })
      if (!this.identity) {
        const connect = await loadIdentity()
        this.identity = await connect()
      }
      // SIN IDENTIDAD NO SE PUEDE SELLAR, y sin sellar no se manda: se para y se dice.
      // Antes se degradaba a `identity = null` y la sala seguía funcionando; eso hoy
      // significaría mandar el chat y las jugadas en claro, que es justo lo que esto
      // viene a cerrar.
      if (!this.identity || !this.identity.me || !this.identity.me.publickey) {
        throw errorWithCode('[lobby] no identity: nothing can be sealed, so nothing is sent', 'no-identity')
      }
      await this._wireSealing(mod)
      this._wire()
      await proxy.connect()
      await this._identify()
      this._ready = true
      this.emit('ready', this.token)
      return this.token
    })()
    try { return await this._connecting } finally { this._connecting = null }
  }

  /**
   * EL PUENTE DE LA BÓVEDA. En el navegador la privada de cifrado no está en la app:
   * vive dentro del iframe y no sale. `identitySealing` (pilar ≥ 0.21.0) delega sellar
   * y abrir en `identity.encrypt`/`decrypt`, que es la MISMA cripto — no es cripto
   * nueva, y por eso no se escribe aquí.
   *
   * La llave que se anuncia es la del PERFIL EN ESTE APARATO (`getEncryptionPubkey`),
   * que es durable: una llave de sesión se perdería en cada recarga y dejaría sin abrir
   * lo que alguien nos hubiera sellado mientras (las invitaciones esperan 24 h).
   */
  /** @param {typeof import('@dotrino/proxy-client')} mod */
  async _wireSealing (mod) {
    // Esto va SIEMPRE, incluso si otro módulo ya configuró el cliente: `requireSealed`
    // solo se puede encender, y es la mitad que no se puede perder por el camino.
    const proxy = this._px
    const identity = this._id
    proxy.updateConfig({ requireSealed: true })
    if (proxy.myEncPub && proxy.sealing) { this._myEncPub = proxy.myEncPub; return }
    if (typeof mod.identitySealing !== 'function') {
      throw errorWithCode('[lobby] @dotrino/proxy-client >= 0.21.0 required (identitySealing)', 'no-sealing-support')
    }
    if (typeof identity.getEncryptionPubkey !== 'function') {
      throw errorWithCode('[lobby] this identity exposes no getEncryptionPubkey()', 'no-encpub')
    }
    const encPub = await identity.getEncryptionPubkey()
    if (!encPub) throw errorWithCode('[lobby] the vault returned no encryption key', 'no-encpub')
    this._myEncPub = encPub
    proxy.updateConfig({
      myEncPub: encPub,
      sealing: mod.identitySealing(identity, { app: SEAL_APP })
    })
  }

  _wire () {
    if (this._wired) return
    this._wired = true

    // Reconexión: el proxy reasigna token; reidentificamos y avisamos para que
    // las salas vuelvan a anunciarse / re-saludar.
    const proxy = this._px
    let firstToken = false
    proxy.on('token', async () => {
      if (!firstToken) { firstToken = true; return } // el primer token lo maneja connect()
      try { await this._identify() } catch (e) { console.warn('[lobby] re-identify failed:', e) }
      this.emit('reconnect', this.token)
      this.emit('ready', this.token)
    })

    proxy.on('message', (/** @type {string} */ from, /** @type {unknown} */ payload, /** @type {import('./types.js').MessageMeta} */ meta) => {
      const env = parseEnvelope(payload)
      if (!env) return
      // LO QUE NO VIENE SELLADO SE TIRA. Con `requireSealed` el pilar ya no entrega
      // texto en claro, así que esto es el cinturón además del tirante: el cliente es
      // un singleton que comparte la app, y si algún día alguien lo crea sin exigirlo,
      // por aquí no entra igual.
      if (!(meta && meta.sealed)) {
        console.warn(`[lobby] dropped an unsealed message (kind=${env.k}) from ${from}`)
        return
      }
      const subs = this._subs.get(env.g)
      if (!subs || !subs.size) return
      for (const fn of [...subs]) {
        try { fn(from, env, meta) } catch (e) { console.error('[lobby] sub handler error:', e) }
      }
    })

    // Eventos de presencia (no namespaced; las salas filtran por canal).
    proxy.on('peer_disconnected', (/** @type {string} */ token, /** @type {string | undefined} */ channel) => this.emit('peer_disconnected', token, channel || null))
    // «Ese token es esta identidad», del saludo del transporte. Es lo que permite
    // sellarle a alguien a quien solo conocíamos por su dirección.
    proxy.on('peer_identity', (/** @type {string} */ token, /** @type {string} */ publickey) => this.emit('peer_identity', token, publickey))
    proxy.on('channel_joined', (/** @type {string} */ channel, /** @type {string} */ token) => this.emit('channel_joined', channel, token))
    proxy.on('channel_left', (/** @type {string} */ channel, /** @type {string} */ token) => this.emit('channel_left', channel, token))
    proxy.on('disconnect', (/** @type {unknown} */ d) => this.emit('disconnect', d))
  }

  async _identify () {
    if (!this.identity || !this.proxy || !this.proxy.token) return
    const me = this.identity.me
    const publickey = me && me.publickey
    if (!publickey) return
    const identity = this.identity
    const sign = (/** @type {object} */ d) => identity.signData(d)
    // El sobre lo arma el pilar (`identifyAs`), que le pone el destinatario.
    await this.proxy.identifyAs({ publickey, sign })
    // Y SE ESPERA AL ANUNCIO DE LA LLAVE. `identify` lo lanza por detrás y sin
    // bloquear, que para casi todo está bien; aquí no: el primer mensaje de una sala
    // sale inmediatamente después, y quien lo reciba preguntará por nuestra llave. Si
    // el anuncio todavía va firmándose en la bóveda, esa pregunta vuelve `no-encpub` y
    // el que llega se queda fuera sin saber por qué.
    if (this._myEncPub) {
      await this.proxy.announceEncPub({ publickey, encPub: this._myEncPub, sign })
    }
  }

  /**
   * Demultiplexor: registra un handler para un gameId. Devuelve desuscriptor.
   * @param {string} gameId
   * @param {SubscribeFn} fn
   * @returns {() => void}
   */
  subscribe (gameId, fn) {
    let set = this._subs.get(gameId)
    if (!set) { set = new Set(); this._subs.set(gameId, set) }
    set.add(fn)
    return () => { const s = this._subs.get(gameId); if (s) s.delete(fn) }
  }

  // ── Envío ──────────────────────────────────────────────────────

  /**
   * Envío SELLADO por token, que es como hablan los de una sala (y lo único que puede
   * subir a WebRTC). `peerPubkey` es opcional: si no se pasa, lo resuelve el saludo del
   * transporte. Si no se puede sellar, LANZA — no hay camino de vuelta al texto claro.
   *
   * @param {string} token
   * @param {object} env sobre de protocol.js
   * @param {string} [peerPubkey] identidad detrás del token, cuando la sala ya la sabe
   * @returns {Promise<void>}
   */
  sendSealedTo (token, env, peerPubkey) {
    // El pilar declara `opts` obligatorio, pero acepta que falte: sin `peerPubkey` lo saca del saludo.
    return this._px.sendSealedTo(token, env, /** @type {{ peerPubkey?: string }} */ (peerPubkey ? { peerPubkey } : undefined))
  }

  /**
   * ¿Firmó `publickey` estos datos? Es `verifyData` del pilar (ECDSA P-256 sobre el JSON
   * canónico, el mismo formato que `signData` de la bóveda). Contesta sí o no; no lanza.
   * @param {string} publickey
   * @param {unknown} data
   * @param {string} signature
   * @returns {Promise<boolean>}
   */
  async verifySignature (publickey, data, signature) {
    const mod = await loadProxyModule()
    return mod.verifyData(publickey, data, signature)
  }

  /**
   * Envío SELLADO por pubkey estable (cola offline 24 h). Invitaciones y re-clave.
   * @param {string | string[]} pubkeys
   * @param {object} env
   * @returns {Promise<void>}
   */
  sendSealedByPubkey (pubkeys, env) {
    return this._px.sendSealed(pubkeys, env)
  }

  // ── ¿De quién es este token? ───────────────────────────────────

  /**
   * Lo que el saludo dejó apuntado, o `null` si nadie lo ha dicho todavía.
   * @param {string} token
   * @returns {string | null}
   */
  pubkeyOfToken (token) {
    return (this.proxy && typeof this.proxy.pubkeyOfToken === 'function') ? this.proxy.pubkeyOfToken(token) : null
  }

  /** Decirle a un token quién soy. El otro contesta el suyo una vez (pilar ≥ 0.22.0). */
  /** @param {string | string[]} token */
  helloTo (token) { this._px.helloTo(token) }

  /**
   * SABER CON QUIÉN SE HABLA ANTES DE HABLAR. Saluda y espera a que conteste quién es.
   * Es lo único que separa a dos desconocidos de poder sellarse: sin esto se sabe la
   * dirección y ninguna identidad.
   *
   * Si nadie contesta, LANZA con `no-peer-identity` — no hay camino que acabe mandando
   * en claro «porque no se supo a quién».
   * @param {string} token
   * @param {{ timeout?: number }} [opts]
   * @returns {Promise<string>}
   */
  peerIdentity (token, { timeout = 2000 } = {}) {
    const known = this.pubkeyOfToken(token)
    if (known) return Promise.resolve(known)
    return new Promise((resolve, reject) => {
      const off = this.on('peer_identity', (/** @type {string} */ t, /** @type {string} */ pk) => {
        if (t !== token) return
        clearTimeout(timer); off(); resolve(pk)
      })
      const timer = setTimeout(() => {
        off()
        reject(errorWithCode(`[lobby] ${token} never said whose it is`, 'no-peer-identity'))
      }, timeout)
      if (timer.unref) timer.unref()
      try { this.helloTo(token) } catch (e) { clearTimeout(timer); off(); reject(e) }
    })
  }

  // ── Canales ────────────────────────────────────────────────────
  // Son PÚBLICOS por diseño (§4.1): publicar/listar salas no se sella, y aquí no
  // viaja nada del usuario — solo el nombre del canal y quién está en él.
  /**
   * @param {string} channel
   * @param {Record<string, any>} [extra]
   */
  publish (channel, extra) { return this._px.publish(channel, extra) }
  /** @param {string} channel */
  unpublish (channel) { return this._px.unpublish(channel) }
  /** @param {string} channel */
  list (channel) { return this._px.list(channel) }
  /** @param {Parameters<LobbyProxy['listChannels']>[0]} [options] */
  listChannels (options) { return this._px.listChannels(options) }
  /** @param {string} channel */
  channelCount (channel) { return this._px.channelCount(channel) }

  // Observación read-only de un canal (proxy ≥ 0.6.2). Degrada elegante: si el
  // cliente/proxy no lo soporta o no responde, resuelve sin colgar (la app cae a
  // polling). Nunca bloquea ni rechaza hacia arriba.
  /**
   * @param {string} channel
   * @returns {Promise<string[] | null>}
   */
  watch (channel) {
    if (!this.proxy || typeof this.proxy.watch !== 'function') return Promise.resolve(null)
    return Promise.race([
      this.proxy.watch(channel).catch(() => null),
      /** @type {Promise<null>} */ (new Promise(res => { const t = setTimeout(() => res(null), 4000); if (t.unref) t.unref() }))
    ])
  }

  /** @param {string} channel */
  unwatch (channel) {
    if (!this.proxy || typeof this.proxy.unwatch !== 'function') return Promise.resolve(null)
    return this.proxy.unwatch(channel).catch(() => null)
  }

  // ── WebRTC (opcional, para partidas de baja latencia) ─────────
  /** @param {string} token */
  connectWebRTC (token) { return this._px.connectWebRTC(token) }
  /** @param {string} token */
  isWebRTCOpen (token) { return this._px.isWebRTCOpen(token) }
}
