/**
 * Las formas de datos de @dotrino/lobby. Solo tipos; `index.d.ts` las reexporta.
 */

import type { Transport } from './index.js'

export type Role = 'host' | 'guest'
export type RoomStatus = 'waiting' | 'playing' | 'paused' | 'ended'
export type SeatStatus = 'open' | 'occupied' | 'disconnected'
export type StartMode = 'ready' | 'full' | 'manual'
export type VacancyPolicy = 'pause' | 'forfeit' | 'fill'
export type HostLostPolicy = 'end' | 'migrate'


/** Spec del motor de turnos autoritativo. El juego aporta funciones puras. */
export interface EngineSpec<S = any, A = any> {
  /** Estado inicial (valor) o factoría que recibe el rng sembrado. */
  initialState: S | ((rng: () => number) => S)
  /** Aplica una acción. ctx = { seat, seats, rng, now }. Lanza Error(reason) para rechazar. */
  reducer: (state: S, action: A, ctx: ReducerCtx) => S
  /** Proyección visible para un asiento (o null = espectador). Default: estado completo. */
  view?: (state: S, seat: string | null) => any
  /** ¿Terminó? → { winner, reason } | falsy. */
  isOver?: (state: S) => { winner: string | null; reason?: string } | null | undefined | false
}

export interface ReducerCtx {
  seat: string
  seats: Record<string, { pubkey: string | null; name: string | null; status: SeatStatus; occupied: boolean }>
  rng: () => number
  now: number
}

export interface SeatView {
  id: string
  pubkey: string | null
  name: string | null
  ready: boolean
  status: SeatStatus
  occupied: boolean
}

/** Quien mira. Sin identidad conocida (aún no saludó con ella) `pubkey` falta. */
export interface SpectatorView { pubkey?: string | null; name?: string | null }

export interface RoomState {
  roomId: string
  gameId: string
  name: string | null
  hostPubkey: string | null
  status: RoomStatus
  seats: Record<string, SeatView>
  spectators: SpectatorView[]
  result: { winner: string | null; reason?: string } | null
  game: any
  version: number
  /** El asiento de quien recibe el estado (el host lo personaliza por destinatario). */
  mySeatId?: string | null
}

export interface RoomSummary {
  roomId: string
  gameId: string
  name: string | null
  hostPubkey: string | null
  /** El apodo del host. */
  hostName: string | null
  status: RoomStatus
  players: number
  openSeats: number
  max: number
  spectators: number
  seats: Array<{ id: string; status: SeatStatus; name: string | null }>
  /**
   * Añadidos por listRooms (enrich): reputación ponderada y flag de contacto. `reputation` es lo
   * que devolvió `reputationOf` del pilar de reputación (`AggregateResult`), que es opcional.
   */
  reputation?: any
  hostScore?: number
  isContact?: boolean
}

export interface Receipt { a: string; b: string; ts: number; sigA: string; sigB: string }

export interface MatchmakingConfig {
  /** Sólo emparejar con avalados por tu red (trustedCount > 0). */
  requireVouched?: boolean
  /** Score mínimo 0..1 para admitir/emparejar. */
  minReputation?: number
  /** Priorizar salas de contactos al ordenar. Default true. */
  preferContacts?: boolean
}

export interface CreateLobbyOptions {
  /** Namespace del juego (canales). Obligatorio. */
  gameId: string
  /** Asientos: ['white','black'] o { min, max }. */
  seats?: string[] | { min?: number; max?: number }
  /** Motor de turnos opcional. Sin él, la sala funciona en modo relay. */
  engine?: EngineSpec
  /** Instancia de Identity ya conectada (si no, se conecta sola). */
  identity?: LobbyIdentity | null
  /** Instancia de createVaultReputation (opcional). */
  reputation?: LobbyReputation | null
  /** Cliente proxy ya creado (reuso de conexión). */
  proxy?: LobbyProxy | null
  /** Transporte ya creado (avanzado / tests). */
  transport?: Transport
  /** URL del proxy. */
  url?: string
  start?: StartMode
  onSeatVacated?: VacancyPolicy
  onHostLost?: HostLostPolicy
  allowSpectators?: boolean
  maxSpectators?: number
  /** Grace period (ms) para reclamar asiento tras caída. Default 45000. */
  disconnectGraceMs?: number
  /** Exigir challenge/response antes de sentar (anti-impersonación). Default true. */
  requireVerify?: boolean
  matchmaking?: MatchmakingConfig
  /** Nombre a mostrar del jugador. */
  playerName?: string
  /** Semilla del motor (si se omite, la elige el host). */
  seed?: number | string
  /** Indicador derivado que se co-firma al acabar (por defecto `elo`). */
  resultIndicator?: string
  /** Su ámbito (por defecto el `gameId`). */
  resultScope?: string | null
}

export interface CreateRoomOptions { name?: string; playerName?: string; seed?: number | string }
export interface JoinRoomOptions {
  playerName?: string
  /**
   * Identidad del host. Con ella el saludo sale SELLADO desde el primer mensaje.
   * Viene en el resumen de `listRooms` (`hostPubkey`) y en la invitación (`from`);
   * si falta, se la pregunta al saludo del transporte (`helloTo`).
   */
  hostPubkey?: string
}
export interface QuickMatchOptions extends CreateRoomOptions, JoinRoomOptions {
  /** Ventana (ms) para descubrir salas. */
  timeout?: number
  /** Asiento a tomar automáticamente. */
  seat?: string
  /** Auto-sentarse al unir/crear. Default true. */
  autoSeat?: boolean
}

export type BroadcastStatus = 'connecting' | 'live' | 'host-offline' | 'denied' | 'closed'

/** Lo que lleva el enlace de una emisión (`encodeBroadcastRef` / `decodeBroadcastRef`). */
export interface BroadcastRef {
  /** Nombra el canal; estable, sobrevive a que el emisor reconecte o recargue. */
  key: string
  /** Prueba que se tiene el enlace; viaja siempre sellado. */
  secret: string
  /** Llave del emisor: solo se aceptan estados firmados por ella. */
  hostPubkey: string
}

export interface Engine {
  readonly started: boolean
  readonly seed: number | string | null
  start (seed?: number | string): any
  apply (seat: string, action: any, seatsSnapshot?: any): any
  getState (): any
  load (state: any): void
  viewFor (seat: string | null): any
  checkOver (): { winner: string | null; reason?: string } | null
  reset (): void
}

/** Un sobre del protocolo del lobby (`envelope`). */
export interface Envelope {
  __ccl: number
  /** gameId */
  g: string
  /** roomId */
  r: string
  /** tipo de mensaje (uno de `K`) */
  k: string
  /** lo que lleva: su forma la dice `k` */
  d: any
  /** número de secuencia autoritativo (host → guest) */
  s?: number
}

/** Un sobre ya leído (`parseEnvelope`). */
export interface ParsedEnvelope { g: string; r: string; k: string; d: any; s: number | null }

/** Lo que devuelve la firma de la bóveda: el paquete con quién firmó y la cadena (vault >= 0.84). Un texto suelto es de un vault viejo. */
export type SignedPackage = { signature: string; publickey?: string; chain?: object[] } | string

/** Mi mitad de una co-firma: la firma, quién firmó (el aparato) y la cadena que lo ata a la identidad. */
export interface SignedHalf { sig: string; signer: string | undefined; chain: object[] }

/**
 * Lo que el lobby usa de `@dotrino/identity`. Se describe aquí porque el `index.d.ts` de identity
 * dice que `signData` devuelve `{ signature, publickey }` sin la cadena, que sí llega y se usa.
 */
export interface LobbyIdentity {
  me?: { publickey?: string; nickname?: string } | null
  signData (data: object): Promise<SignedPackage>
  getEncryptionPubkey? (): Promise<string | null | undefined>
  makeChallenge (): Promise<{ nonce: string }>
  signChallenge (nonce: string): Promise<unknown>
  verifyResponse (response: any): Promise<{ ok: boolean; publickey?: string; encryptionPubkey?: string | null } | null | undefined>
  listContacts? (): Promise<Array<{ publickey: string; nickname?: string }>>
  addContact? (c: { publickey: string; nickname?: string; lastToken?: string | null }): Promise<unknown>
}

/** Lo que el lobby usa de `@dotrino/reputation` (`createVaultReputation`). */
export interface LobbyReputation {
  reputationOf (pubkey: string): Promise<{ score: number | null; trustedCount: number } | null>
  /**
   * Para quién se co-firman los eventos (el registro). `createVaultReputation` lo lleva en
   * `client.audience`; un objeto hecho a mano (las pruebas) puede traerlo aquí.
   */
  audience?: string
  client?: { audience?: string }
  rate (pubkey: string, valueOrIndicators: number | Record<string, number>, opts?: { notes?: string; receipt?: Receipt }): Promise<{ ok: boolean; txBound: boolean }>
}

/**
 * El cliente del proxio (`WebSocketProxyClient`). `node` y `knownNodes` existen en el cliente
 * pero su `index.d.ts` no los declara.
 */
export type LobbyProxy = import('@dotrino/proxy-client').WebSocketProxyClient & {
  node?: string | null
  knownNodes?: string[]
  readonly myEncPub?: string | null
  readonly sealing?: unknown
}

/** Lo que llega con un mensaje del transporte. */
export interface MessageMeta { sealed?: boolean; fromPubkey?: string | null; [k: string]: unknown }

export type SubscribeFn = (from: string, env: ParsedEnvelope, meta: MessageMeta) => void

/** Opciones de `ratePlayer`. */
export interface RatePlayerOptions {
  notes?: string
  nickname?: string
  /** Añadirlo a contactos (por defecto sí). */
  addContact?: boolean
  /** Su token actual, para guardarlo con el contacto. */
  token?: string | null
  receipt?: Receipt
}

/** Un asiento tal como lo lleva el host. */
export interface SeatRecord {
  id: string
  pubkey: string | null
  token: string | null
  name: string | null
  ready: boolean
  status: SeatStatus
  disconnectAt: number | null
}

/** Alguien en la sala (jugador o espectador), por su token. */
export interface Member {
  pubkey?: string | null
  name?: string | null
  verified?: boolean
  nonce?: string
  lastSeen?: number
  /** Asiento pedido antes de verificarse (`true`: el primero libre). */
  pendingSeat?: string | true | null
}

/** Asientos ya normalizados (`normalizeSeats`). */
export interface SeatsSpec { ids: string[]; min: number; max: number; named: boolean }

/** El veredicto de la puerta de reputación. */
export type GateVerdict = { ok: boolean; reason?: string; rep?: unknown }
export type Gate = (pubkey: string) => Promise<GateVerdict>

/** La configuración que el Lobby arma al crearse (`createLobby`). */
export interface LobbyConfig {
  seats: SeatsSpec
  engineSpec: EngineSpec | null
  allowSpectators?: boolean
  maxSpectators?: number
  start?: StartMode
  onSeatVacated?: VacancyPolicy
  onHostLost?: HostLostPolicy
  disconnectGraceMs?: number
  requireVerify?: boolean
  identity: LobbyIdentity
  reputation: LobbyReputation | null
  matchmaking: MatchmakingConfig
  playerName: string | null
  seed?: number | string
  resultIndicator: string
  resultScope: string | null
}

/** La configuración de una sala (`Lobby._roomConfig`). */
export interface RoomConfig {
  seats: SeatsSpec
  engineSpec: EngineSpec | null
  allowSpectators: boolean
  maxSpectators: number
  start: StartMode
  onSeatVacated: VacancyPolicy
  onHostLost: HostLostPolicy
  disconnectGraceMs: number
  requireVerify: boolean
  gate: Gate | null
  identity: LobbyIdentity | null
  reputation: LobbyReputation | null
  name: string | null
  hostPubkey: string | null
  playerName: string | null
  seed?: number | string
  resultIndicator: string
  resultScope: string
}

/** La mitad de un resultado (evento) ofrecida a co-firmar. */
export interface PendingResult {
  data: { op: 'event'; aud: string; indicator: string; scope: string; a: string; b: string; outcome: 'a' | 'b' | 'draw'; ts: number }
  sigA: string
  signerA: string | undefined
  chainA: object[]
  token: string
}

/** Un recibo, entero o a medio co-firmar. */
export interface ReceiptRecord {
  a: string
  b: string
  ts: number
  sigA: string
  signerA?: string
  chainA?: object[]
  sigB?: string
  signerB?: string
  chainB?: object[]
}
