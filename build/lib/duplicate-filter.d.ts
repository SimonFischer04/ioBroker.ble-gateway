import type { Advertisement } from './scanner';
/** Copies of one packet arrive within this time (suppliers send in batches). */
export declare const DUPLICATE_WINDOW_MS = 1000;
/** All manufacturer data blocks of an advertisement, in the order received. */
export declare function manufacturerBlocks(adv: Advertisement): Buffer[];
export declare class DuplicateFilter {
    private readonly delivered;
    /**
     * Whether another receiver already delivered this packet. If not, it is
     * remembered as delivered.
     *
     * @param adv the advertisement
     * @param radio who received it, as in `BlePacket.radio`
     * @param now the current time
     */
    isDuplicate(adv: Advertisement, radio: string, now?: number): boolean;
    /** Forgets what left the window (random addresses rotate). */
    prune(now?: number): void;
}
