// Comprobación de tipos, no una prueba: que el código (src/*.js) cumple lo que promete el
// `index.d.ts` publicado. La corre `npm run type-check`; no se ejecuta.
/* eslint-disable no-unused-vars */
import { Room } from '../src/room.js'
import { Lobby, createLobby } from '../src/lobby.js'
import { Broadcast, newBroadcastRef, encodeBroadcastRef, decodeBroadcastRef } from '../src/broadcast.js'
import { Transport } from '../src/transport.js'
import { createEngine } from '../src/engine.js'
import { createRepGate, rankRooms, ratePlayer, receiptPayload, signReceiptHalf } from '../src/reputation.js'
import { discoveryChannel, roomChannel, broadcastChannel, envelope, parseEnvelope } from '../src/protocol.js'
import { mulberry32, hashSeed, shuffle, normalizeSeats, samePubkey } from '../src/util.js'

// Una instancia de cada clase del código tiene que valer donde el .d.ts pide la suya.
/** @param {Room} x @returns {import('../src/index.js').Room} */ export const room = (x) => x
/** @param {Lobby} x @returns {import('../src/index.js').Lobby} */ export const lobby = (x) => x
/** @param {Broadcast} x @returns {import('../src/index.js').Broadcast} */ export const broadcast = (x) => x
/** @param {Transport} x @returns {import('../src/index.js').Transport} */ export const transport = (x) => x

/** @type {typeof import('../src/index.js').createLobby} */ export const f1 = createLobby
/** @type {typeof import('../src/index.js').createEngine} */ export const f2 = createEngine
/** @type {typeof import('../src/index.js').createRepGate} */ export const f3 = createRepGate
/** @type {typeof import('../src/index.js').rankRooms} */ export const f4 = rankRooms
/** @type {typeof import('../src/index.js').ratePlayer} */ export const f5 = ratePlayer
/** @type {typeof import('../src/index.js').receiptPayload} */ export const f6 = receiptPayload
/** @type {typeof import('../src/index.js').signReceiptHalf} */ export const f7 = signReceiptHalf
/** @type {typeof import('../src/index.js').discoveryChannel} */ export const f8 = discoveryChannel
/** @type {typeof import('../src/index.js').roomChannel} */ export const f9 = roomChannel
/** @type {typeof import('../src/index.js').broadcastChannel} */ export const f10 = broadcastChannel
/** @type {typeof import('../src/index.js').envelope} */ export const f11 = envelope
/** @type {typeof import('../src/index.js').parseEnvelope} */ export const f12 = parseEnvelope
/** @type {typeof import('../src/index.js').mulberry32} */ export const f13 = mulberry32
/** @type {typeof import('../src/index.js').hashSeed} */ export const f14 = hashSeed
/** @type {typeof import('../src/index.js').shuffle} */ export const f15 = shuffle
/** @type {typeof import('../src/index.js').normalizeSeats} */ export const f16 = normalizeSeats
/** @type {typeof import('../src/index.js').samePubkey} */ export const f17 = samePubkey
/** @type {typeof import('../src/index.js').newBroadcastRef} */ export const f18 = newBroadcastRef
/** @type {typeof import('../src/index.js').encodeBroadcastRef} */ export const f19 = encodeBroadcastRef
/** @type {typeof import('../src/index.js').decodeBroadcastRef} */ export const f20 = decodeBroadcastRef
