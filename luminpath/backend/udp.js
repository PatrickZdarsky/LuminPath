import { udpPorts } from '../src/outputs.js';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';

export function validateTarget(config) {
  const host = config?.host?.trim?.();
  const port = config?.port ?? udpPorts[config?.type] ?? udpPorts.ddp;
  const httpPort = config?.httpPort ?? 80;
  const count = config?.pixelCount;
  if (
    !host ||
    host.length > 253 ||
    !/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host) ||
    host.includes('..')
  )
    throw new Error('Enter a controller IPv4 address or hostname.');
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isInteger(httpPort) ||
    httpPort < 1 ||
    httpPort > 65535
  )
    throw new Error('Enter valid UDP and HTTP ports.');
  if (!Number.isInteger(count) || count < 1 || count > 20000)
    throw new Error('Enter the controller’s addressable pixel count (1–20,000).');
  return { host, port, httpPort, pixelCount: count };
}

export async function resolveTarget(host) {
  let timer;
  const { address } = await Promise.race([
    lookup(host, { family: 4 }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Controller hostname lookup timed out.')), 2500);
    }),
  ]).finally(() => clearTimeout(timer));
  const [first, ...rest] = address.split('.').map(Number);
  if (first === 0 || first >= 224 || rest.every((part) => part === 255))
    throw new Error('Use a unicast controller address.');
  return address;
}

export class UdpOutput {
  constructor(config) {
    this.config = validateTarget(config);
    this.closed = false;
    this.socket = createSocket('udp4');
    this.socket.on('error', (error) => {
      this.socketError = error;
    });
  }
  async sendFrame(pixels) {
    if (this.closed) return 0;
    if (pixels.length !== this.config.pixelCount * 3)
      throw new Error('Frame size does not match the controller pixel count.');
    this.address ||= await resolveTarget(this.config.host);
    if (this.closed) return 0;
    if (this.socketError) {
      const error = this.socketError;
      this.socketError = null;
      throw error;
    }
    const packets = this.packets(pixels);
    let sent = 0;
    for (const packet of packets) {
      if (this.closed) return sent;
      await new Promise((resolve, reject) =>
        this.socket.send(packet, this.config.port, this.address, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
      sent++;
    }
    return sent;
  }
  close() {
    this.closed = true;
    try {
      this.socket.close();
    } catch (error) {
      if (error.code !== 'ERR_SOCKET_DGRAM_NOT_RUNNING') throw error;
    }
  }
}
