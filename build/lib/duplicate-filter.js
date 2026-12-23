"use strict";
// Several receivers in one house hear the same packet of a device. The first copy
// goes to the subscribers, the copies of the other receivers are dropped.
//
// A copy is a packet of another receiver, within DUPLICATE_WINDOW_MS, that says
// nothing the first one did not say. It need not be the same byte for byte: one
// receiver asks for the scan response (with the name), the other does not, and
// noble keeps the name and drops all but the last manufacturer data block. The
// same receiver hearing a packet again is the device repeating it: passed on.
//
// Only packets that involve a supplier are compared. The own controller and the
// remote radios (apps) deliver next to each other as they always did, and what
// an app delivers is never dropped.
Object.defineProperty(exports, "__esModule", { value: true });
exports.DuplicateFilter = exports.DUPLICATE_WINDOW_MS = void 0;
exports.manufacturerBlocks = manufacturerBlocks;
const radios_1 = require("./radios");
const suppliers_1 = require("./suppliers");
/** Copies of one packet arrive within this time (suppliers send in batches). */
exports.DUPLICATE_WINDOW_MS = 1000;
/** At most this many packets per device are remembered. */
const MAX_PACKETS = 16;
function contentOf(adv) {
    const content = new Set();
    if (adv.localName) {
        content.add(`name=${adv.localName}`);
    }
    if (adv.txPowerLevel !== undefined) {
        content.add(`tx=${adv.txPowerLevel}`);
    }
    for (const uuid of adv.serviceUuids || []) {
        content.add(`uuid=${uuid}`);
    }
    for (const sd of adv.serviceData || []) {
        content.add(`service=${sd.uuid}:${sd.data.toString('hex')}`);
    }
    for (const block of manufacturerBlocks(adv)) {
        content.add(`manufacturer=${block.toString('hex')}`);
    }
    return content;
}
/** All manufacturer data blocks of an advertisement, in the order received. */
function manufacturerBlocks(adv) {
    return adv.manufacturerDataBlocks || (adv.manufacturerData ? [adv.manufacturerData] : []);
}
class DuplicateFilter {
    delivered = new Map();
    /**
     * Whether another receiver already delivered this packet. If not, it is
     * remembered as delivered.
     *
     * @param adv the advertisement
     * @param radio who received it, as in `BlePacket.radio`
     * @param now the current time
     */
    isDuplicate(adv, radio, now = Date.now()) {
        const recent = (this.delivered.get(adv.address) || []).filter(d => now - d.ts < exports.DUPLICATE_WINDOW_MS);
        const content = contentOf(adv);
        const supplier = (0, suppliers_1.isSupplierId)(radio);
        const duplicate = (supplier || radio === radios_1.LOCAL_RADIO) &&
            recent.some(d => d.radio !== radio &&
                (supplier || (0, suppliers_1.isSupplierId)(d.radio)) &&
                [...content].every(entry => d.content.has(entry)));
        if (!duplicate) {
            recent.push({ radio, ts: now, content });
            if (recent.length > MAX_PACKETS) {
                recent.shift();
            }
        }
        this.delivered.set(adv.address, recent);
        return duplicate;
    }
    /** Forgets what left the window (random addresses rotate). */
    prune(now = Date.now()) {
        for (const [address, list] of this.delivered) {
            if (!list.some(d => now - d.ts < exports.DUPLICATE_WINDOW_MS)) {
                this.delivered.delete(address);
            }
        }
    }
}
exports.DuplicateFilter = DuplicateFilter;
//# sourceMappingURL=duplicate-filter.js.map