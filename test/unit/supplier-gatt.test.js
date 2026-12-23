// GATT through the gateway of a supplier: the whole adapter, with a simulated
// adapter (esphome.0) that answers the gatt:* messages.
const { expect } = require('chai');
const { useFakeController } = require('./fake-controller');
const { SupplierRegistry } = require('../../build/lib/suppliers');
const { parseServices } = require('../../build/lib/supplier-gatt');

const ADDRESS = 'a4:c1:38:12:34:56';
const PROXY = 'esphome.0:proxy-og';
const uuid = short => `0000${short}-0000-1000-8000-00805f9b34fb`;
const b64 = hex => Buffer.from(hex, 'hex').toString('base64');
const PROTOCOL = 'ble-gateway/1';

const SERVICES = [
    {
        uuid: uuid('fff0'),
        handle: 1,
        characteristics: [
            { uuid: uuid('fff1'), handle: 3, properties: 0x12, descriptors: [{ uuid: uuid('2902'), handle: 4 }] },
            { uuid: uuid('fff2'), handle: 6, properties: 0x0c, descriptors: [] },
            { uuid: uuid('fff3'), handle: 8, properties: 0x20, descriptors: [{ uuid: uuid('2902'), handle: 9 }] },
            { uuid: uuid('fff4'), handle: 11, properties: 0x10 },
        ],
    },
    { uuid: uuid('180f'), handle: 20, characteristics: [{ uuid: uuid('fff2'), handle: 22, properties: 0x02 }] },
];

describe('GATT through a supplier', () => {
    const createAdapter = useFakeController();
    let adapter;
    let requests; // what esphome.0 got
    let answers; // command → answer, or a function

    beforeEach(async () => {
        adapter = await createAdapter();
        requests = [];
        answers = {
            'gatt:connect': { ok: true, mtu: 185 },
            'gatt:getServices': { ok: true, services: SERVICES },
            'gatt:read': { ok: true, data: b64('0a0b') },
        };
        const record = adapter.sendTo.bind(adapter);
        adapter.sendTo = (instance, command, msg, callback) => {
            if (!command.startsWith('gatt:')) {
                return record(instance, command, msg, callback);
            }
            requests.push({ instance, command, ...msg });
            const answer = answers[command] ?? { ok: true };
            setImmediate(() => (typeof answer === 'function' ? answer(callback, msg) : callback(answer)));
        };
    });

    async function message(from, command, msg) {
        const callback = {};
        await adapter.options.message({ from: `system.adapter.${from}`, command, message: msg, callback });
        return adapter.sent.find(s => s.callback === callback)?.message;
    }
    const heard = (gatewayId = 'proxy-og', rssi = -60, addressType = 'random', from = 'esphome.0') =>
        message(from, 'gateway:advertisements', {
            gatewayId,
            items: [{ address: ADDRESS, rssi, addressType, data: '' }],
        });
    const announce = (gateways = [{ gatewayId: 'proxy-og', connect: true }], from = 'esphome.0') =>
        message(from, 'gateway:announce', { protocol: PROTOCOL, gateways });
    const pushed = command => adapter.sent.filter(s => s.command === command);
    const sentToProxy = () => requests.map(({ command, handle, data }) => [command, handle, data].filter(v => v !== undefined));

    async function connect(extra = {}, from = 'app.0') {
        const answer = await message(from, 'gattConnect', { address: ADDRESS, ...extra });
        return answer;
    }
    /** Connects and returns a function that sends a command for the connection. */
    async function connected() {
        await heard();
        await announce();
        const { connectionId } = await connect();
        requests.length = 0;
        return (command, msg = {}) => message('app.0', command, { connectionId, ...msg });
    }

    it('answers gateway:announce with the protocol and the epoch', async () => {
        const answer = await announce();
        expect(answer).to.have.all.keys('ok', 'protocol', 'epoch');
        expect(answer.ok).to.equal(true);
        expect(answer.protocol).to.equal(PROTOCOL);
        expect((await announce()).epoch).to.equal(answer.epoch);
        expect(adapter.states.get('ble-gateway.0.gateways.esphome_0_proxy-og.connected')).to.equal(true);
        expect(await message('esphome.0', 'gateway:announce', { protocol: 'ble-gateway/2', gateways: [] })).to.include({
            code: 'UNSUPPORTED_PROTOCOL',
        });
    });

    it('connects and reports like the GATT proxy', async () => {
        await heard();
        const { epoch } = await announce();
        const answer = await connect();
        expect(requests).to.deep.equal([
            {
                instance: 'esphome.0',
                command: 'gatt:connect',
                gatewayId: 'proxy-og',
                address: ADDRESS,
                addressType: 'random',
                epoch,
            },
            { instance: 'esphome.0', command: 'gatt:getServices', gatewayId: 'proxy-og', address: ADDRESS },
        ]);
        expect(answer).to.include({ ok: true, address: ADDRESS, mtu: 185, radio: PROXY });
        expect(answer.characteristics).to.deep.equal([
            { serviceUuid: 'fff0', uuid: 'fff1', properties: ['read', 'notify'] },
            { serviceUuid: 'fff0', uuid: 'fff2', properties: ['writeWithoutResponse', 'write'] },
            { serviceUuid: 'fff0', uuid: 'fff3', properties: ['indicate'] },
            { serviceUuid: 'fff0', uuid: 'fff4', properties: ['notify'] },
            { serviceUuid: '180f', uuid: 'fff2', properties: ['read'] },
        ]);
        const status = await message('admin.0', 'getStatus');
        expect(status.gateways[0]).to.include({ id: PROXY, connect: true, connections: 1 });
        expect(status.connections[0]).to.include({ owner: 'app.0', radio: PROXY });
    });

    it('translates UUIDs to handles and HEX to base64', async () => {
        const send = await connected();
        expect(await send('gattRead', { characteristic: 'fff1' })).to.deep.equal({ ok: true, data: '0a0b' });
        expect(await send('gattWrite', { characteristic: 'fff2', data: '01FF' })).to.deep.equal({ ok: true });
        expect(requests[1].withResponse).to.equal(true);
        await send('gattWrite', { characteristic: 'fff2', data: '02', withoutResponse: true });
        expect(requests[2].withResponse).to.equal(false);
        await send('gattRead', { characteristic: uuid('fff2'), service: '180f' });
        await send('gattWriteDescriptor', { characteristic: 'fff1', descriptor: '2902', data: '0000' });
        expect(await send('gattDescriptors', { characteristic: 'fff1' })).to.deep.equal({
            ok: true,
            descriptors: ['2902'],
        });
        expect(sentToProxy()).to.deep.equal([
            ['gatt:read', 3],
            ['gatt:write', 6, b64('01ff')],
            ['gatt:write', 6, b64('02')],
            ['gatt:read', 22],
            ['gatt:writeDescriptor', 4, b64('0000')],
        ]);
    });

    it('writes the CCCD on subscribe and unsubscribe, and passes notifications on in between', async () => {
        const send = await connected();
        const notify = (handle, from = 'esphome.0') =>
            message(from, 'gateway:notification', {
                gatewayId: 'proxy-og',
                address: ADDRESS,
                handle,
                data: b64('beef'),
            });
        expect(await notify(3)).to.deep.equal({ ok: true });
        expect(pushed('gattNotify')).to.have.length(0);
        await send('gattSubscribe', { characteristic: 'fff1' });
        await send('gattSubscribe', { characteristic: 'fff3' }); // only indicates
        await notify(3);
        await notify(3, 'shelly.0');
        expect(pushed('gattNotify').map(s => [s.instance, s.message])).to.deep.equal([
            ['app.0', { connectionId: 'rgatt1', service: 'fff0', characteristic: 'fff1', data: 'beef' }],
        ]);
        await send('gattUnsubscribe', { characteristic: 'fff1' });
        await notify(3);
        expect(pushed('gattNotify')).to.have.length(1);
        expect(sentToProxy()).to.deep.equal([
            ['gatt:subscribe', 3],
            ['gatt:writeDescriptor', 4, b64('0100')],
            ['gatt:subscribe', 8],
            ['gatt:writeDescriptor', 9, b64('0200')],
            ['gatt:writeDescriptor', 4, b64('0000')],
        ]);
        expect(await message('esphome.0', 'gateway:notification', { gatewayId: 'proxy-og' })).to.include({
            code: 'INVALID_PAYLOAD',
        });
    });

    it('subscribes without a CCCD only with `passive`', async () => {
        const send = await connected();
        const { error } = await send('gattSubscribe', { characteristic: 'fff4' });
        expect(error).to.contain('ATT error 0x0a (attribute not found)');
        requests.length = 0;
        expect(await send('gattSubscribe', { characteristic: 'fff4', passive: true })).to.deep.equal({ ok: true });
        expect(await send('gattUnsubscribe', { characteristic: 'fff4' })).to.deep.equal({ ok: true });
        expect(sentToProxy()).to.deep.equal([['gatt:subscribe', 11]]);
    });

    it('refuses what the protocol has no message for', async () => {
        const send = await connected();
        const read = await send('gattReadDescriptor', { characteristic: 'fff1', descriptor: '2902' });
        expect(read.error).to.equal(`Gateway ${PROXY} cannot read descriptors`);
        const both = await send('gattWriteAndSubscribe', {
            characteristic: 'fff2',
            data: '01',
            subscribeCharacteristic: 'fff1',
        });
        expect(both.error).to.equal(`Gateway ${PROXY} cannot write and subscribe in one step`);
        expect(requests).to.have.length(0);
        await send('gattDisconnect');
        expect((await connect({ writeAndSubscribe: true })).error).to.contain(both.error);
    });

    it('passes the errors of the supplier on', async () => {
        const send = await connected();
        answers['gatt:read'] = { error: 'Read not permitted', code: 'GATT_ERROR' };
        expect(await send('gattRead', { characteristic: 'fff1' })).to.deep.equal({ error: 'Read not permitted' });
        // the format of ioBroker.ble2 is none
        answers['gatt:read'] = { error: null, result: { data: '' } };
        expect((await send('gattRead', { characteristic: 'fff1' })).error).to.equal('Unexpected answer to gatt:read');
    });

    it('leaves nothing connected when a connect fails half way', async () => {
        await heard();
        await announce();
        answers['gatt:connect'] = { error: 'No free slot', code: 'NO_FREE_SLOT' };
        expect((await connect()).error).to.equal('No free slot');
        expect(sentToProxy()).to.deep.equal([['gatt:connect']]);
        answers['gatt:connect'] = { ok: true, mtu: 23 };
        answers['gatt:getServices'] = { ok: true, services: 'none' };
        expect((await connect()).error).to.equal('Unexpected answer to gatt:getServices');
        expect(requests.at(-1).command).to.equal('gatt:disconnect');
        expect((await message('admin.0', 'getStatus')).connections).to.have.length(0);
    });

    it('drops a connection that comes after the connect timed out', async () => {
        await heard();
        await announce();
        const realTimeout = adapter.setTimeout;
        adapter.setTimeout = (cb, ms) => realTimeout(cb, ms > 10000 ? 10 : ms);
        answers['gatt:connect'] = callback => setTimeout(() => callback({ ok: true, mtu: 23 }), 40);
        expect((await connect()).error).to.equal(`Connect timeout for ${ADDRESS}`);
        await new Promise(resolve => setTimeout(resolve, 60));
        expect(requests.map(r => r.command)).to.deep.equal(['gatt:connect', 'gatt:getServices', 'gatt:disconnect']);
    });

    it('tells the owner when the link drops, the gateway goes or its instance stops', async () => {
        const ended = () => pushed('gattDisconnected').map(s => [s.instance, s.message.reason]);
        await connected();
        await message('esphome.0', 'gateway:connectionState', {
            gatewayId: 'proxy-og',
            address: ADDRESS,
            connected: false,
            error: 8,
        });
        expect(ended()).to.deep.equal([['app.0', 'disconnected (error 8)']]);
        await connect();
        adapter.options.stateChange('system.adapter.esphome.0.alive', { val: false });
        await new Promise(resolve => setImmediate(resolve));
        expect(ended()[1]).to.deep.equal(['app.0', `gateway ${PROXY} is offline (esphome.0 stopped)`]);
        expect((await connect({ radio: PROXY })).error).to.equal(`Gateway ${PROXY} is not connected`);
    });

    it('closes the connections of an owner that stops', async () => {
        await connected();
        adapter.options.stateChange('system.adapter.app.0.alive', { val: false });
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(sentToProxy()).to.deep.equal([['gatt:disconnect']]);
    });

    describe('choice of the receiver', () => {
        it('takes the loudest one that can connect and has a free slot', async () => {
            await heard('a', -50);
            await heard('b', -60);
            await heard('c', -70);
            await heard('d', -80);
            await announce([
                { gatewayId: 'a', connect: false },
                { gatewayId: 'b', connect: true, freeSlots: 0, slotLimit: 3 },
                { gatewayId: 'c', connect: true, freeSlots: 1, slotLimit: 3 },
                { gatewayId: 'd', connect: true },
            ]);
            expect((await connect()).radio).to.equal('esphome.0:c');
            // its last slot is used by this very device: a reconnect may have it
            await announce([{ gatewayId: 'c', connect: true, freeSlots: 0, slotLimit: 3 }]);
            expect((await connect()).radio).to.equal('esphome.0:c');
            expect((await connect({ radio: 'esphome.0:b' })).error).to.equal(
                'Gateway esphome.0:b has no free connection slot',
            );
        });

        it('waits for one that can connect to hear the device', async () => {
            await heard('a', -50);
            await announce([
                { gatewayId: 'a', connect: false },
                { gatewayId: 'b', connect: true },
            ]);
            const answer = connect({ discoverTimeoutMs: 1000 });
            await heard('b', -90);
            expect((await answer).radio).to.equal('esphome.0:b');
        });

        it('takes the address type from the receiver, else from another one, else "public"', async () => {
            await announce();
            await connect({ radio: PROXY });
            await heard('proxy-og', -60, 'unknown');
            await heard('other', -80, 'random');
            await connect({ radio: PROXY });
            await heard('proxy-og', -60, 'public');
            await connect({ radio: PROXY });
            expect(requests.filter(r => r.command === 'gatt:connect').map(r => r.addressType)).to.deep.equal([
                'public',
                'random',
                'public',
            ]);
        });
    });
});

describe('gateway:announce', () => {
    const announce = payload => new SupplierRegistry().announce('esphome.0', payload, 1);
    for (const [what, payload] of [
        ['no object', null],
        ['no gateways', { protocol: PROTOCOL }],
        ['101 gateways', { protocol: PROTOCOL, gateways: new Array(101).fill({ gatewayId: 'a', connect: true }) }],
        ['an invalid gatewayId', { protocol: PROTOCOL, gateways: [{ gatewayId: 'a:b', connect: true }] }],
        ['no `connect`', { protocol: PROTOCOL, gateways: [{ gatewayId: 'a' }] }],
        ['negative freeSlots', { protocol: PROTOCOL, gateways: [{ gatewayId: 'a', connect: true, freeSlots: -1 }] }],
    ]) {
        it(`refuses ${what}`, () => {
            const { response, cameOnline } = announce(payload);
            expect(response).to.have.all.keys('error', 'code');
            expect(response.code).to.equal('INVALID_PAYLOAD');
            expect(cameOnline).to.have.length(0);
        });
    }

    it('counts as a sign of life, and a gateway that was offline has to announce itself again', () => {
        const reg = new SupplierRegistry();
        const msg = { protocol: PROTOCOL, gateways: [{ gatewayId: 'a', connect: true, freeSlots: 3 }] };
        expect(reg.announce('esphome.0', msg, 1, 0)).to.deep.include({
            cameOnline: ['esphome.0:a'],
            newlyConnecting: ['esphome.0:a'],
        });
        expect(reg.announce('esphome.0', msg, 1, 50000)).to.deep.include({ cameOnline: [], newlyConnecting: [] });
        expect(reg.expire(60000)).to.have.length(0);
        expect(reg.expire(110000)).to.have.length(1);
        reg.receive('esphome.0', { gatewayId: 'a', items: [] }, 120000);
        expect(reg.get('esphome.0:a').connect).to.equal(false);
    });
});

describe('parseServices', () => {
    it('refuses another form', () => {
        for (const services of [undefined, [1], [{ uuid: 'fff0', handle: 1 }], [{ uuid: '', handle: 1, characteristics: [] }]]) {
            expect(() => parseServices(services)).to.throw('Unexpected answer to gatt:getServices');
        }
    });
});
