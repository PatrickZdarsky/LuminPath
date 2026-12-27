export const udpPorts = { ddp: 4048, esphome: 21324 };

// A controller receives its own address-ordered byte buffer, independent of geometry/effects.
export class VirtualOutput {
  frame = new Uint8Array();
  sendFrame(pixels) {
    this.frame = pixels;
  }
  close() {
    this.frame = new Uint8Array();
  }
}
