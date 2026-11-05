// Tipos de @dotrino/lobby

import type { LobbyProxy, LobbyIdentity, LobbyReputation, SignedHalf, RatePlayerOptions, SubscribeFn, Envelope, ParsedEnvelope } from './types.js'
import type {
  Role, RoomStatus, SeatStatus, StartMode, VacancyPolicy, HostLostPolicy, EngineSpec, ReducerCtx, SeatView, SpectatorView, RoomState, RoomSummary, Receipt, MatchmakingConfig, CreateLobbyOptions, CreateRoomOptions, JoinRoomOptions, QuickMatchOptions, BroadcastStatus, BroadcastRef, Engine
} from './types.js'

export type {
  Role, RoomStatus, SeatStatus, StartMode, VacancyPolicy, HostLostPolicy, EngineSpec, ReducerCtx, SeatView, SpectatorView, RoomState, RoomSummary, Receipt, MatchmakingConfig, CreateLobbyOptions, CreateRoomOptions, JoinRoomOptions, QuickMatchOptions, BroadcastStatus, BroadcastRef, Engine,
  Envelope, ParsedEnvelope, SignedPackage, SignedHalf, LobbyIdentity, LobbyReputation, LobbyProxy, MessageMeta,
  RatePlayerOptions, SubscribeFn
} from './types.js'

export const STATUS: { WAITING: 'waiting'; PLAYING: 'playing'; PAUSED: 'paused'; ENDED: 'ended' }
export const SEAT: { OPEN: 'open'; OCCUPIED: 'occupied'; DISCONNECTED: 'disconnected' }

/** Emisor de eventos mínimo. */
export declare class Emitter {
  on (event: string, handler: (...args: any[]) => void): () => void
  once (event: string, handler: (...args: any[]) => void): () => void
  off (event: string, handler: (...args: any[]) => void): void
  emit (event: string, ...args: any[]): void
  removeAllListeners (): void
}

/**
 * Una sala. Eventos: 'update'(RoomState), 'state'(game), 'event'({event,data}),
 * 'message'(relay), 'chat', 'started', 'ended'(result), 'closed', 'kicked',
 * 'rejected', 'receipt'({pubkey,receipt}), 'left'.
 */
export declare class Room extends Emitter {
  readonly role: Role
  readonly isHost: boolean
  readonly roomId: string
  readonly gameId: string
  readonly status: RoomStatus
  readonly result: { winner: string | null; reason?: string } | null
  readonly seats: Record<string, SeatView>
  readonly spectators: SpectatorView[]
  readonly game: any
  readonly version: number
  readonly state: RoomState
  readonly mySeat: string | null

  takeSeat (seatId?: string): boolean
  leaveSeat (): void
  setReady (ready?: boolean): void
  spectate (): void
  action (action: any): void
  chat (text: string): void
  send (data: any): void
  /** Host-only: arrancar/reiniciar manualmente. */
  start (): boolean
  /** Califica a un co-jugador (contacto + atestación, con recibo si existe). */
  ratePlayer (pubkey: string, valueOrIndicators: number | Record<string, number>, opts?: RatePlayerOptions): Promise<{ ok: boolean; txBound: boolean }>
  /** Recibo co-firmado con `pubkey` (o null). */
  matchReceipt (pubkey: string): Receipt | null
  leave (): Promise<void>
}

/**
 * Una emisión: uno emite, los demás miran (solo lectura). Eventos:
 * 'state'(state, { at, seq }) quien mira, estado nuevo y verificado;
 * 'status'({ status, reason }); 'viewers'(n) el emisor; 'event'({ event, data }); 'closed'.
 */
export declare class Broadcast extends Emitter {
  readonly role: 'host' | 'viewer'
  readonly isHost: boolean
  readonly gameId: string
  readonly key: string
  readonly channel: string
  readonly hostPubkey: string
  readonly ref: BroadcastRef
  readonly status: BroadcastStatus
  /** Último estado publicado (emisor) o recibido y verificado (quien mira). */
  readonly state: any
  /** Marca de tiempo del último estado; crece siempre, también tras recargar el emisor. */
  readonly at: number
  /** Cuántos miran (solo el emisor). */
  readonly viewers: number
  /** Emisor: firma el estado una vez y lo sella a cada uno de los que miran. */
  publish (state: any): Promise<void>
  close (): Promise<void>
}

export function newBroadcastRef (node?: string | null): { key: string; secret: string }
export function encodeBroadcastRef (ref: BroadcastRef): string
/** Lanza con `code: 'bad-ref'` si el texto no tiene la forma `clave.secreto.x.y`. */
export function decodeBroadcastRef (text: string): BroadcastRef

/**
 * Lobby. Eventos: 'invite'({from, roomId, name, fromName}) cuando un contacto te
 * invita; 'rooms-changed'({type:'joined'|'left', token}) cuando cambia el canal
 * de descubrimiento (llamá listRooms para el detalle actualizado).
 */
export declare class Lobby extends Emitter {
  readonly gameId: string
  /** El transporte compartido por sus salas y emisiones. */
  readonly transport: Transport
  readonly rooms: Room[]
  createRoom (opts?: CreateRoomOptions): Promise<Room>
  joinRoom (roomId: string, opts?: JoinRoomOptions): Promise<Room>
  listRooms (opts?: { timeout?: number; enrich?: boolean }): Promise<RoomSummary[]>
  quickMatch (opts?: QuickMatchOptions): Promise<Room>
  /** Invitación SELLADA por pubkey (cola offline 24 h). Falla con `code` si no se puede sellar. */
  inviteContact (pubkey: string, opts?: { roomId?: string; name?: string }): Promise<void>
  listContacts (): Promise<Array<{ publickey: string; nickname?: string }>>
  reputationOf (pubkey: string): Promise<any>
  /** Emitir en vivo. `opts.ref` retoma una emisión (mismo enlace) tras recargar. */
  openBroadcast (opts?: { ref?: { key: string; secret: string }; maxViewers?: number }): Promise<Broadcast>
  /** Mirar una emisión con la referencia del enlace. */
  watchBroadcast (ref: BroadcastRef): Promise<Broadcast>
  destroy (): Promise<void>
}

/**
 * Transporte del lobby. NO expone ningún envío en claro (CONVENCIONES §4.1) y arranca el
 * cliente con `requireSealed: true`, que corta en las dos direcciones.
 */
export declare class Transport extends Emitter {
  constructor (opts?: { proxy?: LobbyProxy | null; identity?: LobbyIdentity | null; url?: string | null })
  /** El cliente del proxio (tras `connect()`, siempre). */
  proxy: LobbyProxy | null
  /** La identidad con la que firma y sella (tras `connect()`, siempre). */
  identity: LobbyIdentity | null
  readonly token: string | null
  /** Id del proxio al que estamos conectados. */
  readonly node: string | null
  /** Ese proxio y los que conoce: a quiénes se les pregunta por salas. */
  readonly knownNodes: string[]
  readonly isReady: boolean
  /** Mi llave de cifrado (la pública): con ella me sellan los demás. */
  readonly myEncPub: string | null
  connect (): Promise<string | null>
  subscribe (gameId: string, fn: SubscribeFn): () => void
  /** Sellado por token. Sin `peerPubkey` lo resuelve el saludo del transporte. */
  sendSealedTo (token: string, env: object, peerPubkey?: string): Promise<void>
  /** Sellado por pubkey (cola offline 24 h). */
  sendSealedByPubkey (pubkeys: string | string[], env: object): Promise<void>
  /** De quién es un token, según el saludo del transporte; `null` si nadie lo ha dicho. */
  pubkeyOfToken (token: string): string | null
  /** Decirle a un token quién soy (`helloTo` del pilar). El otro contesta una vez. */
  helloTo (token: string | string[]): void
  /** Saluda y espera a saber con quién habla. Lanza `no-peer-identity` si nadie contesta. */
  peerIdentity (token: string, opts?: { timeout?: number }): Promise<string>
  /** ¿Firmó `publickey` estos datos? (`verifyData` del pilar). No lanza. */
  verifySignature (publickey: string, data: unknown, signature: string): Promise<boolean>
  /** Observar un canal sin salir en su lista. Resuelve con los tokens, o `null` si no se pudo. */
  watch (channel: string): Promise<string[] | null>
  unwatch (channel: string): Promise<any>
  publish (channel: string, extra?: Record<string, any>): Promise<any>
  unpublish (channel: string): Promise<any>
  list (channel: string): Promise<string[]>
}

export function createLobby (opts: CreateLobbyOptions): Promise<Lobby>

export function createEngine (spec: EngineSpec): Engine

// Helpers de reputación / contactos
export function createRepGate (reputation: LobbyReputation | null | undefined, gate?: MatchmakingConfig): (pubkey: string) => Promise<{ ok: boolean; reason?: string; rep?: Awaited<ReturnType<LobbyReputation['reputationOf']>> }>
export function rankRooms (rooms: RoomSummary[], ctx?: { reputation?: LobbyReputation | null; contacts?: Set<string>; preferContacts?: boolean }): Promise<RoomSummary[]>
export function ratePlayer (identity: LobbyIdentity | null | undefined, reputation: LobbyReputation | null | undefined, pubkey: string, valueOrIndicators: number | Record<string, number> | null | undefined, opts?: RatePlayerOptions): Promise<{ ok: boolean; txBound: boolean }>
export function receiptPayload (a: string, b: string, ts: number): { op: 'receipt'; a: string; b: string; ts: number }
/** Mi mitad del recibo: la firma, quién firmó (el aparato) y la cadena que lo ata a mi identidad. */
export function signReceiptHalf (identity: LobbyIdentity, a: string, b: string, ts: number): Promise<SignedHalf>

// Protocolo / utilidades
export const K: Record<string, string>
export function discoveryChannel (gameId: string, nodeId?: string | null): string
export function roomChannel (gameId: string, roomId: string): string
export function broadcastChannel (gameId: string, key: string): string
/** `data`: lo que lleva el mensaje; su forma la dice `kind`. */
export function envelope (gameId: string, roomId: string, kind: string, data?: any, seq?: number): Envelope
export function parseEnvelope (payload: unknown): ParsedEnvelope | null
export function mulberry32 (seed: number): () => number
export function hashSeed (str: string): number
export function shuffle<T> (array: T[], rng: () => number): T[]
export function normalizeSeats (spec: string[] | { min?: number; max?: number }): { ids: string[]; min: number; max: number; named: boolean }
export function samePubkey (a: string, b: string): boolean
