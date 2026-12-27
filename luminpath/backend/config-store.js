import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultProfiles } from '../src/profiles.js';

export class ConfigStore {
  constructor(directory) {
    this.directory = resolve(directory);
    this.path = resolve(this.directory, 'config.json');
    this.data = {
      id: randomUUID(),
      ha: null,
      mqtt: null,
      installation: null,
      profiles: structuredClone(defaultProfiles),
      draft: null,
      mqttAutoDisabled: false,
    };
    try {
      this.data = { ...this.data, ...JSON.parse(readFileSync(this.path, 'utf8')) };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.isNew = true;
    }
  }
  save() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temp = resolve(this.directory, `config-${randomUUID()}.tmp`);
    writeFileSync(temp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(temp, this.path);
    this.isNew = false;
  }
}
