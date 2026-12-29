import { UdpOutput, validateTarget, resolveTarget } from './udp.js';

import { udpPorts } from '../src/outputs.js';
export const DDP_PORT = udpPorts.ddp;
export const DDP_PAYLOAD = 1440;

// RGB, 8 bits per component. DDP version 1, destination ID 1.
export function ddpPackets(pixels, firstSequence = 1) {
  if (
    !(pixels instanceof Uint8Array) ||
    pixels.length === 0 ||
    pixels.length % 3 !== 0 ||
    pixels.length > 60000
  )
    throw new Error('DDP requires an address-ordered RGB byte buffer.');
  if (!Number.isInteger(firstSequence) || firstSequence < 1 || firstSequence > 15)
    throw new Error('Invalid DDP sequence.');
  const packets = [];
  let sequence = firstSequence;
  for (let offset = 0; offset < pixels.length; offset += DDP_PAYLOAD) {
    const length = Math.min(DDP_PAYLOAD, pixels.length - offset);
    const packet = Buffer.allocUnsafe(10 + length);
    packet[0] = 0x40 | (offset + length === pixels.length ? 1 : 0);
    packet[1] = sequence;
    packet[2] = 0x0b;
    packet[3] = 1;
    packet.writeUInt32BE(offset, 4);
    packet.writeUInt16BE(length, 8);
    packet.set(pixels.subarray(offset, offset + length), 10);
    packets.push(packet);
    sequence = sequence === 15 ? 1 : sequence + 1;
  }
  return { packets, nextSequence: sequence };
}

export class DDPOutput extends UdpOutput {
  sequence = 1;
  packets(pixels) {
    const { packets, nextSequence } = ddpPackets(pixels, this.sequence);
    this.sequence = nextSequence;
    return packets;
  }
}

export async function inspectWled(config, signal) {
  const target = validateTarget(config);
  const address = await resolveTarget(target.host);
  const timeout = AbortSignal.timeout(3000);
  const response = await fetch(`http://${address}:${target.httpPort}/json/info`, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`WLED returned HTTP ${response.status}.`);
  const info = await response.json();
  if (typeof info.ver !== 'string' || !Number.isInteger(info.leds?.count))
    throw new Error('The target did not return valid WLED device information.');
  return {
    name: String(info.name || 'WLED'),
    version: info.ver,
    pixels: info.leds.count,
    fps: info.leds.fps ?? null,
    rgbw: info.leds.rgbw ?? Boolean(info.leds.lc & 2),
    live: typeof info.live === 'boolean' ? info.live : null,
    powerLimit: info.leds.maxpwr ?? null,
    matches: info.leds.count === target.pixelCount,
  };
}
