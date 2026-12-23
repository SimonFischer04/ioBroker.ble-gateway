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

import { LOCAL_RADIO } from './radios';
import { isSupplierId } from './suppliers';
import type { Advertisement } from './scanner';

/** Copies of one packet arrive within this time (suppliers send in batches). */
export const DUPLICATE_WINDOW_MS = 1000;
/** At most this many packets per device are remembered. */
const MAX_PACKETS = 16;

interface Delivered {
    radio: string;
    ts: number;
    /** Everything the packet says, as "<kind>=<value>". */
    content: Set<string>;
}

function contentOf(adv: Advertisement): Set<string> {
    const content = new Set<string>();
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
export function manufacturerBlocks(adv: Advertisement): Buffer[] {
    return adv.manufacturerDataBlocks || (adv.manufacturerData ? [adv.manufacturerData] : []);
}

export class DuplicateFilter {
    private readonly delivered = new Map<string, Delivered[]>();

    /**
     * Whether another receiver already delivered this packet. If not, it is
     * remembered as delivered.
     *
     * @param adv the advertisement
     * @param radio who received it, as in `BlePacket.radio`
     * @param now the current time
     */
    public isDuplicate(adv: Advertisement, radio: string, now = Date.now()): boolean {
        const recent = (this.delivered.get(adv.address) || []).filter(d => now - d.ts < DUPLICATE_WINDOW_MS);
        const content = contentOf(adv);
        const supplier = isSupplierId(radio);
        const duplicate =
            (supplier || radio === LOCAL_RADIO) &&
            recent.some(
                d =>
                    d.radio !== radio &&
                    (supplier || isSupplierId(d.radio)) &&
                    [...content].every(entry => d.content.has(entry)),
            );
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
    public prune(now = Date.now()): void {
        for (const [address, list] of this.delivered) {
            if (!list.some(d => now - d.ts < DUPLICATE_WINDOW_MS)) {
                this.delivered.delete(address);
            }
        }
    }
}
