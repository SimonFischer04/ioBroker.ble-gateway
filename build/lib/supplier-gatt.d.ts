/** A connection of a supplier ended without being asked to (supplier → gateway). */
export declare const GATEWAY_CONNECTION_STATE = "gateway:connectionState";
/** A notification or indication (supplier → gateway). */
export declare const GATEWAY_NOTIFICATION = "gateway:notification";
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
    descriptors: {
        uuid: string;
        handle: number;
    }[];
}
type Command = Record<string, unknown>;
/**
 * The characteristics in the answer of `gatt:getServices`. Throws if it has another form.
 *
 * @param services the `services` of the answer
 */
export declare function parseServices(services: unknown): Characteristic[];
export declare class SupplierGatt {
    private readonly host;
    /** By number of the connection. */
    private readonly links;
    private counter;
    constructor(host: SupplierGattHost);
    /**
     * Carries out a command of RadioGatt and hands its result back.
     *
     * @param radio full id of the gateway, e.g. "esphome.0:proxy-og"
     * @param command the command as an app gets it (see radio-gatt.ts)
     */
    push(radio: string, command: Command): Promise<void>;
    /**
     * `gateway:notification` of a supplier. False if the message is invalid.
     *
     * @param sender the sending instance
     * @param payload the message as received
     */
    handleNotification(sender: string, payload: unknown): boolean;
    /**
     * `gateway:connectionState` of a supplier: a connection ended. False if the message is invalid.
     *
     * @param sender the sending instance
     * @param payload the message as received
     */
    handleConnectionState(sender: string, payload: unknown): boolean;
    /** A gateway went offline: its connections are gone. */
    forget(radio: string): void;
    private execute;
    private connect;
    private subscribe;
    private writeDescriptor;
    /** Ends a connection, unless it has ended or another one to the device has replaced it. */
    private end;
    private linkTo;
    private target;
    private request;
}
export {};
