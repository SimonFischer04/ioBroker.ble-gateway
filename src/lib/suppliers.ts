// Suppliers: other adapters (ioBroker.esphome, ioBroker.shelly, ...) that
// receive BLE advertisements through hardware of their own and hand them to the
// gateway. The message is the one of ioBroker.ble2, the answer that of remote radios.
//
//   supplier → gateway  sendTo('ble-gateway.0', 'gateway:advertisements', { gatewayId, items })
//                       ← { ok: true, accepted, rejected } or { error, code: 'INVALID_PAYLOAD' }
//
// There is no registration: a supplier's gateway exists from its first message
// on. It is the sending instance and the gatewayId, "esphome.0:proxy-og" - that
// is also its name in `BlePacket.radio`. Ids of remote radios contain no ":", so
// the two never clash. Empty `items` only say "still here"; a gateway without a
// message for SUPPLIER_TIMEOUT_MS is offline, and so are all gateways of an
// instance that stops.
//
// A gateway that can connect devices is announced, again and again as a sign of life:
//
//   supplier → gateway  sendTo('ble-gateway.0', 'gateway:announce',
//                              { protocol, gateways: [{ gatewayId, connect, freeSlots?, slotLimit? }] })
//                       ← { ok: true, protocol, epoch } or { error, code }
//
// The connections themselves are in supplier-gatt.ts.

import { createHash } from 'node:crypto';
import { type InvalidPayload, parseItems } from './radios';
import type { Advertisement } from './scanner';
import type { GatewayAdvertisementsAnswer, GatewayAnnounceAnswer } from '../types';

/** Advertisements of a supplier (supplier → gateway). */
export const GATEWAY_ADVERTISEMENTS = 'gateway:advertisements';
/** Which gateways of a supplier can connect devices (supplier → gateway). */
export const GATEWAY_ANNOUNCE = 'gateway:announce';
/** The only protocol of `gateway:announce`. */
export const GATEWAY_PROTOCOL = 'ble-gateway/1';

/** A gateway that sent nothing for this long is offline. */
export const SUPPLIER_TIMEOUT_MS = 60000;
/** How often the gateways are checked for that. */
export const SUPPLIER_CHECK_MS = 5000;

/** At most this many gateways in one `gateway:announce`. */
const MAX_ANNOUNCED = 100;
/** Connections of a gateway that does not say how many it can hold. */
const DEFAULT_SLOTS = 16;
const GATEWAY_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;

/** A valid `gateway:advertisements` message. */
export interface ParsedGatewayAdvertisements {
    /** The id within the sending instance, e.g. "proxy-og". */
    gatewayId: string;
    advertisements: Advertisement[];
    /** Items skipped because they were invalid. */
    rejected: number;
}

/** What a message of a supplier led to. */
export interface SupplierDelivery {
    /** The answer for the supplier. */
    response: GatewayAdvertisementsAnswer;
    /** The full id of the gateway, for `BlePacket.radio`. Missing if the message was refused. */
    id?: string;
    advertisements: Advertisement[];
    /** The gateway was offline or unknown before this message. */
    cameOnline: boolean;
}

/** What a gateway says about its connections in `gateway:announce`. */
export interface GatewayCapabilities {
    /** Whether it can connect devices. */
    connect: boolean;
    /** How many more connections it can open now, if it knows. */
    freeSlots?: number;
    /** How many it can have at the same time, if it knows. */
    slotLimit?: number;
}

/** What a `gateway:announce` led to. */
export interface SupplierAnnouncement {
    /** The answer for the supplier. */
    response: GatewayAnnounceAnswer;
    /** The gateways that were offline or unknown before. */
    cameOnline: string[];
    /** The gateways that did not connect devices before. */
    newlyConnecting: string[];
}

/** A gateway as the one that carries out GATT commands (see radio-gatt.ts). */
export interface SupplierRadio {
    id: string;
    maxConnections: number;
    writeAndSubscribe: false;
}

/** A gateway as `getStatus` lists it. */
export interface GatewayInfo extends GatewayCapabilities {
    /** "<sender>:<gatewayId>", as in `BlePacket.radio`. */
    id: string;
    /** The instance that delivers the advertisements, e.g. "esphome.0". */
    sender: string;
    connected: boolean;
    /** When the last advertisement came. */
    lastAdvertisement?: number;
    /** Advertisements received since the adapter started. */
    advertisements: number;
    /** How many of them were skipped because another receiver delivered the same packet first. */
    duplicates: number;
}

interface SupplierEntry extends GatewayInfo {
    /** When it last sent anything, empty items included. */
    lastMessage: number;
}

const INVALID_GATEWAY_ID = '"gatewayId" must consist of 1 to 64 letters, digits, "_", "-" or "."';

function invalid(error: string): InvalidPayload {
    return { error, code: 'INVALID_PAYLOAD' };
}

/**
 * Whether a radio (see `BlePacket.radio`) is the gateway of a supplier.
 *
 * @param radio "local", the id of a remote radio or "<instance>:<gatewayId>"
 */
export function isSupplierId(radio: string): boolean {
    return radio.includes(':');
}

/**
 * Validates a `gateway:advertisements` message. Invalid items are counted and
 * skipped; an invalid message as a whole is an error.
 *
 * @param payload the message as received
 */
export function parseGatewayAdvertisements(payload: unknown): ParsedGatewayAdvertisements | InvalidPayload {
    if (payload == null || typeof payload !== 'object') {
        return invalid('The message must be an object');
    }
    const { gatewayId, items } = payload as Record<string, unknown>;
    if (typeof gatewayId !== 'string' || !GATEWAY_ID_RE.test(gatewayId)) {
        return invalid(INVALID_GATEWAY_ID);
    }
    const parsed = parseItems(items);
    return 'error' in parsed ? parsed : { gatewayId, ...parsed };
}

function isCount(value: unknown): value is number | undefined {
    return value === undefined || (Number.isInteger(value) && (value as number) >= 0);
}

/**
 * Validates a `gateway:announce` message.
 *
 * @param payload the message as received
 */
export function parseGatewayAnnounce(
    payload: unknown,
): { gateways: Map<string, GatewayCapabilities> } | Extract<GatewayAnnounceAnswer, { error: string }> {
    if (payload == null || typeof payload !== 'object') {
        return invalid('The message must be an object');
    }
    const { protocol, gateways: list } = payload as Record<string, unknown>;
    if (protocol !== GATEWAY_PROTOCOL) {
        return { error: `Only the protocol "${GATEWAY_PROTOCOL}" is supported`, code: 'UNSUPPORTED_PROTOCOL' };
    }
    if (!Array.isArray(list) || list.length > MAX_ANNOUNCED) {
        return invalid(`"gateways" must be an array of at most ${MAX_ANNOUNCED} gateways`);
    }
    const gateways = new Map<string, GatewayCapabilities>();
    for (const entry of list) {
        const { gatewayId, connect, freeSlots, slotLimit } = (entry || {}) as Record<string, unknown>;
        if (typeof gatewayId !== 'string' || !GATEWAY_ID_RE.test(gatewayId)) {
            return invalid(INVALID_GATEWAY_ID);
        }
        if (typeof connect !== 'boolean') {
            return invalid(`"connect" of ${gatewayId} must be true or false`);
        }
        if (!isCount(freeSlots) || !isCount(slotLimit)) {
            return invalid(`"freeSlots" and "slotLimit" of ${gatewayId} must be whole numbers from 0`);
        }
        gateways.set(gatewayId, { connect, freeSlots, slotLimit });
    }
    return { gateways };
}

/** Knows the gateways of all suppliers that sent something since the adapter started. */
export class SupplierRegistry {
    private readonly gateways = new Map<string, SupplierEntry>();

    /** Whether a gateway is online: any, or any of one instance. */
    public hasConnected(sender?: string): boolean {
        for (const g of this.gateways.values()) {
            if (g.connected && (sender === undefined || g.sender === sender)) {
                return true;
            }
        }
        return false;
    }

    public get(id: string): GatewayInfo | undefined {
        return this.gateways.get(id);
    }

    /**
     * A `gateway:advertisements` message.
     *
     * @param sender the sending instance, e.g. "esphome.0"
     * @param payload the message as received
     * @param now the current time
     */
    public receive(sender: string, payload: unknown, now = Date.now()): SupplierDelivery {
        const parsed = parseGatewayAdvertisements(payload);
        if ('error' in parsed) {
            return { response: parsed, advertisements: [], cameOnline: false };
        }
        const { gateway, cameOnline } = this.heardFrom(sender, parsed.gatewayId, now);
        if (parsed.advertisements.length) {
            gateway.lastAdvertisement = now;
            gateway.advertisements += parsed.advertisements.length;
        }
        return {
            response: { ok: true, accepted: parsed.advertisements.length, rejected: parsed.rejected },
            id: gateway.id,
            advertisements: parsed.advertisements,
            cameOnline,
        };
    }

    /**
     * A `gateway:announce` message.
     *
     * @param sender the sending instance, e.g. "esphome.0"
     * @param payload the message as received
     * @param epoch when this adapter started
     * @param now the current time
     */
    public announce(sender: string, payload: unknown, epoch: number, now = Date.now()): SupplierAnnouncement {
        const parsed = parseGatewayAnnounce(payload);
        if ('error' in parsed) {
            return { response: parsed, cameOnline: [], newlyConnecting: [] };
        }
        const cameOnline: string[] = [];
        const newlyConnecting: string[] = [];
        for (const [gatewayId, capabilities] of parsed.gateways) {
            const { gateway, cameOnline: isNew } = this.heardFrom(sender, gatewayId, now);
            if (isNew) {
                cameOnline.push(gateway.id);
            }
            if (capabilities.connect && !gateway.connect) {
                newlyConnecting.push(gateway.id);
            }
            Object.assign(gateway, capabilities);
        }
        return { response: { ok: true, protocol: GATEWAY_PROTOCOL, epoch }, cameOnline, newlyConnecting };
    }

    /** A gateway for GATT commands, as long as it is online. */
    public radio(id: string): SupplierRadio | undefined {
        const gateway = this.gateways.get(id);
        return gateway?.connected
            ? { id, maxConnections: gateway.slotLimit ?? DEFAULT_SLOTS, writeAndSubscribe: false }
            : undefined;
    }

    /** Counts a packet of a gateway that was skipped because another receiver delivered it first. */
    public countDuplicate(id: string): void {
        const gateway = this.gateways.get(id);
        if (gateway) {
            gateway.duplicates++;
        }
    }

    /** Takes the gateways offline that sent nothing for too long, and returns them. */
    public expire(now = Date.now()): GatewayInfo[] {
        return this.disconnect(g => now - g.lastMessage >= SUPPLIER_TIMEOUT_MS);
    }

    /** Takes all gateways of an instance offline (it stopped), and returns them. */
    public senderGone(sender: string): GatewayInfo[] {
        return this.disconnect(g => g.sender === sender);
    }

    /** The gateways as `getStatus` lists them. */
    public info(): GatewayInfo[] {
        return [...this.gateways.values()].map(({ lastMessage: _lastMessage, ...info }) => ({ ...info }));
    }

    // Any message of a gateway: it is there.
    private heardFrom(sender: string, gatewayId: string, now: number): { gateway: SupplierEntry; cameOnline: boolean } {
        const id = `${sender}:${gatewayId}`;
        let gateway = this.gateways.get(id);
        if (!gateway) {
            gateway = {
                id,
                sender,
                connected: false,
                advertisements: 0,
                duplicates: 0,
                connect: false,
                lastMessage: now,
            };
            this.gateways.set(id, gateway);
        }
        const cameOnline = !gateway.connected;
        gateway.connected = true;
        gateway.lastMessage = now;
        return { gateway, cameOnline };
    }

    private disconnect(gone: (g: SupplierEntry) => boolean): GatewayInfo[] {
        const list = [...this.gateways.values()].filter(g => g.connected && gone(g));
        for (const g of list) {
            // What it can do is announced again when it is back
            Object.assign(g, { connected: false, connect: false, freeSlots: undefined, slotLimit: undefined });
        }
        return list;
    }
}

// Ids that stay readable with "." and ":" replaced by "_": without a "_" of their
// own, no two of them become alike.
const READABLE_ID_RE = /^[a-z0-9-]+\.\d+:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/;

/**
 * The part of an object id for a gateway: "esphome.0:proxy-og" → "esphome_0_proxy-og".
 * A "." would open another level in the object tree. Ids that could become alike
 * that way ("a.b" and "a_b") get a hash of the full id appended. The same rule as
 * in ioBroker.ble2, so a gateway has the same name in both.
 *
 * @param id full id of the gateway
 */
export function supplierObjectId(id: string): string {
    const readable = id.replace(/[^A-Za-z0-9-]/g, '_');
    return READABLE_ID_RE.test(id)
        ? readable
        : `${readable}__${createHash('sha256').update(id).digest('hex').slice(0, 12)}`;
}
