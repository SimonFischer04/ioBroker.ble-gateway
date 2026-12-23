"use strict";
// Copy of ioBroker.ble2's `src/lib/gateway-protocol.ts` (MIT), only formatted by
// this repository's rules: both sides use the same messages, so change it there
// first. Of the commands listed below, this adapter accepts
// `gateway:advertisements` (see suppliers.ts).
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_ADVERTISEMENTS_PER_MESSAGE = exports.MAX_WRITE_SEQUENCE_LENGTH = exports.GATEWAY_FEATURES = exports.GattCommands = exports.GatewayCommands = exports.GATEWAY_PROTOCOL = void 0;
/**
 * The gateway interface "ble-gateway/1": how other adapters deliver BLE advertisements
 * they received (e.g. from an ESPHome Bluetooth proxy) to this adapter.
 *
 * This file has no dependencies, so adapters that deliver advertisements can copy it.
 *
 *   adapter.sendTo("ble.0", "gateway:advertisements", {
 *       gatewayId: "proxy-og",
 *       items: [{ address: "a4:c1:38:12:34:56", rssi: -67, data: "<base64>" }],
 *   });
 *
 * There is no registration: a gateway is created when its first advertisement arrives.
 * It is identified by the sending instance and the gatewayId, e.g. "esphome.0:proxy-og".
 *
 * Gateways that can open connections to devices announce themselves with "gateway:announce" and
 * report ended connections and notifications with "gateway:connectionState" and "gateway:notification".
 * This adapter then sends the "gatt:*" commands (GattCommands) to the instance that announced the gateway.
 */
exports.GATEWAY_PROTOCOL = 'ble-gateway/1';
/** The commands this adapter accepts via sendTo */
exports.GatewayCommands = {
    /** Delivers a batch of received advertisements */
    advertisements: 'gateway:advertisements',
    /** Announces the gateways of an instance and what they can do */
    announce: 'gateway:announce',
    /** Reports that a connection ended without being asked to */
    connectionState: 'gateway:connectionState',
    /** Delivers a notification of a subscribed characteristic */
    notification: 'gateway:notification',
    /** Lists the known gateways */
    getGateways: 'getGateways',
    /** Lists the devices that were recently received, with the gateways that see them */
    getDevices: 'getDevices',
    /** Lists the services of a device */
    discoverServices: 'discoverServices',
    /** Reads a characteristic of a device */
    readCharacteristic: 'readCharacteristic',
    /** Writes a characteristic of a device */
    writeCharacteristic: 'writeCharacteristic',
};
/** The commands this adapter sends to the instance that announced a gateway */
exports.GattCommands = {
    connect: 'gatt:connect',
    disconnect: 'gatt:disconnect',
    getServices: 'gatt:getServices',
    read: 'gatt:read',
    write: 'gatt:write',
    subscribe: 'gatt:subscribe',
    writeDescriptor: 'gatt:writeDescriptor',
    /** Only for gateways with the feature "writeSequence" */
    writeSequence: 'gatt:writeSequence',
};
/** Optional commands a gateway can support */
exports.GATEWAY_FEATURES = ['writeSequence'];
/** Most entries in one "gatt:writeSequence" */
exports.MAX_WRITE_SEQUENCE_LENGTH = 64;
exports.MAX_ADVERTISEMENTS_PER_MESSAGE = 500;
//# sourceMappingURL=gateway-protocol.js.map