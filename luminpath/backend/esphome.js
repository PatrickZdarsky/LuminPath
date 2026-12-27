import { UdpOutput } from './udp.js';

export class ESPHomeOutput extends UdpOutput {
  constructor(config) {
    super({ ...config, type: 'esphome' });
  }

  packets(pixels) {
    // DNRGB uses a pixel offset, a one-second blanking timeout and RGB triples.
    const packets = [];
    for (let offset = 0; offset < pixels.length; offset += 1440) {
      const data = pixels.subarray(offset, offset + 1440);
      const packet = Buffer.alloc(4 + data.length);
      packet[0] = 4;
      packet[1] = 1;
      packet.writeUInt16BE(offset / 3, 2);
      packet.set(data, 4);
      packets.push(packet);
    }
    return packets;
  }
}
