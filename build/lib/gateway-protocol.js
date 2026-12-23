"use strict";
// The messages of "ble-gateway/1", with which other adapters deliver BLE
// advertisements they received (e.g. from an ESPHome Bluetooth proxy). Names and
// formats are those of ioBroker.ble2's `src/lib/gateway-protocol.ts`; here is only
// what this adapter supports. No dependencies, so senders can copy the file.
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_ADVERTISEMENTS_PER_MESSAGE = exports.GatewayCommands = void 0;
/** The commands this adapter accepts via sendTo. */
exports.GatewayCommands = {
    /** Delivers a batch of received advertisements. */
    advertisements: 'gateway:advertisements',
};
exports.MAX_ADVERTISEMENTS_PER_MESSAGE = 500;
//# sourceMappingURL=gateway-protocol.js.map