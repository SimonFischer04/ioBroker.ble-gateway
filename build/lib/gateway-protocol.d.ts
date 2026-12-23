/** The commands this adapter accepts via sendTo. */
export declare const GatewayCommands: {
    /** Delivers a batch of received advertisements. */
    readonly advertisements: "gateway:advertisements";
};
export declare const MAX_ADVERTISEMENTS_PER_MESSAGE = 500;
/** One received advertisement in "gateway:advertisements". */
export interface GatewayAdvertisement {
    /** MAC address of the sending device, e.g. "a4:c1:38:12:34:56". Upper case and "-" are accepted. */
    address: string;
    /** Defaults to "unknown". */
    addressType?: 'public' | 'random' | 'unknown';
    /** Signal strength in dBm. */
    rssi: number;
    /**
     * The raw payload of the advertisement, base64 encoded: the AD structures as they were received,
     * optionally followed by those of the scan response.
     */
    data: string;
    /** Whether the device accepts connections, if the gateway knows. */
    connectable?: boolean;
}
/** Payload of "gateway:advertisements". */
export interface GatewayAdvertisementsMessage {
    /** Identifies the gateway within the sending instance. Letters, digits, "_", "-" and ".", up to 64 chars. */
    gatewayId: string;
    /** At most MAX_ADVERTISEMENTS_PER_MESSAGE items. Empty: the gateway is still there. */
    items: GatewayAdvertisement[];
}
/** Result of "gateway:advertisements". */
export interface GatewayAdvertisementsResult {
    /** How many items were accepted. */
    accepted: number;
    /** How many items were skipped because they were invalid. */
    rejected: number;
}
export type GatewayErrorCode = 'INVALID_PAYLOAD';
/** All commands answer with either a result or an error. */
export type GatewayResponse<T> = {
    error: null;
    result: T;
} | {
    error: {
        code: GatewayErrorCode;
        message: string;
    };
};
