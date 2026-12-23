// GATT through the receivers of other adapters (suppliers, see suppliers.ts), e.g.
// an ESPHome Bluetooth proxy. RadioGatt runs these connections like those of the
// remote radios: owners, queue, timeouts, pushes. Here its commands, which an app
// would carry out, become the `gatt:*` messages of ioBroker.ble2's gateway
// protocol. Those know handles and base64 instead of UUIDs and HEX.
//
//   gateway → supplier  sendTo('esphome.0', command, { gatewayId, address, ... }), answered with
//                       { ok: true, ... } or { error, code }
//     gatt:connect          { addressType, epoch }           → mtu
//     gatt:getServices      {}                               → services: [{ uuid, handle,
//                             characteristics: [{ uuid, handle, properties, descriptors: [{ uuid, handle }] }] }]
//     gatt:read             { handle }                       → data
//     gatt:write            { handle, data, withResponse }
//     gatt:writeDescriptor  { handle, data }
//     gatt:subscribe        { handle }
//     gatt:disconnect       {}
//   supplier → gateway  sendTo('ble-gateway.0', 'gateway:notification', { gatewayId, address, handle, data })
//                       sendTo('ble-gateway.0', 'gateway:connectionState', { gatewayId, address, connected: false, error? })
//
// `gatt:subscribe` only makes the supplier pass notifications on; the CCCD of the
// device is written with `gatt:writeDescriptor`. There is no message to read a
// descriptor or to write and subscribe in one step: both are refused.

import { decodeBase64, normalizeAddress } from './radios';
import { normalizeUuid } from './uuid';

/** A connection of a supplier ended without being asked to (supplier → gateway). */
export const GATEWAY_CONNECTION_STATE = 'gateway:connectionState';
/** A notification or indication (supplier → gateway). */
export const GATEWAY_NOTIFICATION = 'gateway:notification';

const CCCD = '2902';
const NOTIFY = 0x10;
const INDICATE = 0x20;
/** The bits of `properties`, named as noble does. */
const PROPERTIES: [number, string][] = [
    [0x01, 'broadcast'],
    [0x02, 'read'],
    [0x04, 'writeWithoutResponse'],
    [0x08, 'write'],
    [NOTIFY, 'notify'],
    [INDICATE, 'indicate'],
    [0x40, 'authenticatedSignedWrites'],
    [0x80, 'extendedProperties'],
];

/** What the GATT of the suppliers needs from the gateway. */
export interface SupplierGattHost {
    /** When the gateway started: a new value tells a supplier that its old connections are nobody's. */
    epoch: number;
    /** Send a message to an instance; `callback` gets the answer. */
    send(instance: string, command: string, message: unknown, callback: (answer: unknown) => void): void;
    /** Address type of a device, as it was received; needed to connect. */
    addressType(radio: string, address: string): 'public' | 'random';
    /** The result of a command. False if nobody waits for it any more. */
    result(radio: string, payload: Record<string, unknown>): boolean;
    notify(radio: string, payload: Record<string, unknown>): void;
    disconnected(radio: string, payload: Record<string, unknown>): void;
}

interface Characteristic {
    service: string;
    uuid: string;
    handle: number;
    properties: number;
    descriptors: { uuid: string; handle: number }[];
}

interface Link {
    conn: number;
    /** The full id, "<instance>:<gatewayId>". */
    radio: string;
    address: string;
    characteristics: Characteristic[];
    /** Handles whose notifications are wanted → whether the CCCD was written for that. */
    subscribed: Map<number, boolean>;
}

type Command = Record<string, unknown>;

function isHandle(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 0;
}

function listOf(value: unknown): Record<string, unknown>[] {
    if (!Array.isArray(value) || value.some(e => !e || typeof e !== 'object')) {
        throw new Error('Unexpected answer to gatt:getServices');
    }
    return value as Record<string, unknown>[];
}

function uuidAndHandle(entry: Record<string, unknown>): { uuid: string; handle: number } {
    const uuid = typeof entry.uuid === 'string' ? normalizeUuid(entry.uuid) : '';
    if (!uuid || !isHandle(entry.handle)) {
        throw new Error('Unexpected answer to gatt:getServices');
    }
    return { uuid, handle: entry.handle };
}

/**
 * The characteristics in the answer of `gatt:getServices`. Throws if it has another form.
 *
 * @param services the `services` of the answer
 */
export function parseServices(services: unknown): Characteristic[] {
    return listOf(services).flatMap(s => {
        const service = uuidAndHandle(s).uuid;
        return listOf(s.characteristics).map(c => ({
            service,
            ...uuidAndHandle(c),
            properties: Number(c.properties) || 0,
            descriptors: listOf(c.descriptors ?? []).map(uuidAndHandle),
        }));
    });
}

function hexToBase64(hex: unknown): string {
    return Buffer.from(hex as string, 'hex').toString('base64');
}

export class SupplierGatt {
    private readonly host: SupplierGattHost;
    /** By number of the connection. */
    private readonly links = new Map<number, Link>();
    private counter = 0;

    public constructor(host: SupplierGattHost) {
        this.host = host;
    }

    /**
     * Carries out a command of RadioGatt and hands its result back.
     *
     * @param radio full id of the gateway, e.g. "esphome.0:proxy-og"
     * @param command the command as an app gets it (see radio-gatt.ts)
     */
    public async push(radio: string, command: Command): Promise<void> {
        let result: Command;
        try {
            result = await this.execute(radio, command);
        } catch (e) {
            this.host.result(radio, { req: command.req, error: (e as Error).message || 'failed' });
            return;
        }
        const wanted = this.host.result(radio, { ...result, req: command.req });
        if (!wanted && command.op === 'connect') {
            // It came too late: nobody owns the connection
            await this.end(this.links.get(result.conn as number)).catch(() => undefined);
        }
    }

    /**
     * `gateway:notification` of a supplier. False if the message is invalid.
     *
     * @param sender the sending instance
     * @param payload the message as received
     */
    public handleNotification(sender: string, payload: unknown): boolean {
        const { handle, data } = (payload || {}) as Record<string, unknown>;
        const target = this.target(sender, payload);
        const value = decodeBase64(data);
        if (!target || !isHandle(handle) || !value) {
            return false;
        }
        const link = this.linkTo(target.radio, target.address);
        const c = link?.characteristics.find(ch => ch.handle === handle);
        if (link && c && link.subscribed.has(handle)) {
            this.host.notify(link.radio, {
                conn: link.conn,
                service: c.service,
                characteristic: c.uuid,
                data: value.toString('hex'),
            });
        }
        return true;
    }

    /**
     * `gateway:connectionState` of a supplier: a connection ended. False if the message is invalid.
     *
     * @param sender the sending instance
     * @param payload the message as received
     */
    public handleConnectionState(sender: string, payload: unknown): boolean {
        const { connected, error } = (payload || {}) as Record<string, unknown>;
        const target = this.target(sender, payload);
        if (!target || connected !== false) {
            return false;
        }
        const link = this.linkTo(target.radio, target.address);
        if (link) {
            this.links.delete(link.conn);
            const reason = typeof error === 'number' ? `disconnected (error ${error})` : 'disconnected';
            this.host.disconnected(link.radio, { conn: link.conn, reason });
        }
        return true;
    }

    /** A gateway went offline: its connections are gone. */
    public forget(radio: string): void {
        for (const link of this.links.values()) {
            if (link.radio === radio) {
                this.links.delete(link.conn);
            }
        }
    }

    // --- internals ---------------------------------------------------------

    private async execute(radio: string, command: Command): Promise<Command> {
        if (command.op === 'connect') {
            return this.connect(radio, command.address as string);
        }
        const link = this.links.get(command.conn as number);
        if (!link || link.radio !== radio) {
            throw new Error('The connection has ended');
        }
        if (command.op === 'disconnect') {
            await this.end(link);
            return {};
        }
        const c = link.characteristics.find(
            ch => ch.uuid === command.characteristic && (!command.service || ch.service === command.service),
        );
        if (!c) {
            throw new Error(`Characteristic ${String(command.characteristic)} not found on ${link.address}`);
        }
        const { handle } = c;
        switch (command.op) {
            case 'read': {
                const value = decodeBase64((await this.request(link, 'gatt:read', { handle })).data);
                if (!value) {
                    throw new Error('Unexpected answer to gatt:read');
                }
                return { data: value.toString('hex') };
            }
            case 'write':
                await this.request(link, 'gatt:write', {
                    handle,
                    data: hexToBase64(command.data),
                    withResponse: !command.withoutResponse,
                });
                return {};
            case 'subscribe':
                await this.subscribe(link, c, !!command.passive);
                return {};
            case 'unsubscribe': {
                // Nothing tells the supplier to stop: the device does, and what still comes is dropped
                const cccdWritten = link.subscribed.get(handle);
                link.subscribed.delete(handle);
                if (cccdWritten) {
                    await this.writeDescriptor(link, c, CCCD, '0000');
                }
                return {};
            }
            case 'descriptors':
                return { descriptors: c.descriptors.map(d => d.uuid) };
            case 'writeDescriptor':
                await this.writeDescriptor(link, c, command.descriptor as string, command.data as string);
                return {};
            case 'readDescriptor':
                throw new Error(`Gateway ${radio} cannot read descriptors`);
            default:
                throw new Error(`Gateway ${radio} does not know ${String(command.op)}`);
        }
    }

    private async connect(radio: string, address: string): Promise<Command> {
        const old = this.linkTo(radio, address);
        if (old) {
            this.links.delete(old.conn);
        }
        const link: Link = { conn: ++this.counter, radio, address, characteristics: [], subscribed: new Map() };
        this.links.set(link.conn, link);
        let mtu: unknown;
        try {
            ({ mtu } = await this.request(link, 'gatt:connect', {
                addressType: this.host.addressType(radio, address),
                epoch: this.host.epoch,
            }));
        } catch (e) {
            this.links.delete(link.conn);
            throw e;
        }
        try {
            link.characteristics = parseServices((await this.request(link, 'gatt:getServices', {})).services);
            if (this.links.get(link.conn) !== link) {
                throw new Error(`The connection to ${address} has ended`);
            }
            return {
                conn: link.conn,
                mtu,
                characteristics: link.characteristics.map(c => ({
                    serviceUuid: c.service,
                    uuid: c.uuid,
                    properties: PROPERTIES.filter(([bit]) => c.properties & bit).map(([, name]) => name),
                })),
            };
        } catch (e) {
            await this.end(link).catch(() => undefined);
            throw e;
        }
    }

    private async subscribe(link: Link, c: Characteristic, passive: boolean): Promise<void> {
        link.subscribed.set(c.handle, false);
        try {
            await this.request(link, 'gatt:subscribe', { handle: c.handle });
            if (!passive) {
                // Notifications if the characteristic has both, like noble
                const value = c.properties & INDICATE && !(c.properties & NOTIFY) ? '0200' : '0100';
                await this.writeDescriptor(link, c, CCCD, value);
                link.subscribed.set(c.handle, true);
            }
        } catch (e) {
            link.subscribed.delete(c.handle);
            throw e;
        }
    }

    private async writeDescriptor(link: Link, c: Characteristic, uuid: string, hex: string): Promise<void> {
        const descriptor = c.descriptors.find(d => d.uuid === uuid);
        if (!descriptor) {
            // As the own controller reports it: a client may retry a subscribe with `passive`
            throw new Error(`ATT error 0x0a (attribute not found) on ${c.uuid}, descriptor ${uuid}`);
        }
        await this.request(link, 'gatt:writeDescriptor', { handle: descriptor.handle, data: hexToBase64(hex) });
    }

    /** Ends a connection, unless it has ended or another one to the device has replaced it. */
    private async end(link: Link | undefined): Promise<void> {
        if (link && this.links.delete(link.conn)) {
            await this.request(link, 'gatt:disconnect', {});
        }
    }

    private linkTo(radio: string, address: string): Link | undefined {
        return [...this.links.values()].find(l => l.radio === radio && l.address === address);
    }

    private target(sender: string, payload: unknown): { radio: string; address: string } | undefined {
        const { gatewayId, address } = (payload || {}) as Record<string, unknown>;
        const mac = normalizeAddress(address);
        return typeof gatewayId === 'string' && mac ? { radio: `${sender}:${gatewayId}`, address: mac } : undefined;
    }

    // No timeout of its own: RadioGatt has one for every command.
    private request(link: Link, command: string, extra: Command): Promise<Command> {
        const separator = link.radio.indexOf(':');
        const message = { gatewayId: link.radio.slice(separator + 1), address: link.address, ...extra };
        return new Promise((resolve, reject) => {
            this.host.send(link.radio.slice(0, separator), command, message, answer => {
                const a = (answer || {}) as Command;
                if (a.ok === true) {
                    resolve(a);
                } else {
                    reject(new Error(typeof a.error === 'string' ? a.error : `Unexpected answer to ${command}`));
                }
            });
        });
    }
}
