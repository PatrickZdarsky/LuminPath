export const defaultProfiles = [
  { name: 'day', brightness: 45, color: '#ffc58c' },
  { name: 'evening', brightness: 10, color: '#ffb273' },
  { name: 'night', brightness: 0.1, color: '#ffb47c' },
];

export function validateProfiles(profiles) {
  if (!Array.isArray(profiles) || !profiles.length || profiles.length > 32)
    throw new Error('Save between 1 and 32 profiles.');
  const names = new Set(['custom']);
  return profiles.map(({ name, brightness, color, boost }) => {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.trim().length > 40 ||
      /[\x00-\x1f]/.test(name)
    )
      throw new Error('Use a profile name of 1–40 characters.');
    name = name.trim();
    if (names.has(name.toLowerCase()))
      throw new Error('Use unique names. “custom” is reserved for manual adjustments.');
    names.add(name.toLowerCase());
    if (
      !Number.isFinite(brightness) ||
      brightness < 0 ||
      brightness > 100 ||
      !Number.isInteger(brightness * 10)
    )
      throw new Error('Use a brightness between 0 and 100% in steps of 0.1%.');
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color))
      throw new Error('Choose a valid color.');
    const result = { name, brightness, color: color.toLowerCase() };
    if (boost) {
      if (typeof boost.sensorId !== 'string' || !boost.sensorId.trim())
        throw new Error('Choose a sensor for the local boost.');
      if (!Number.isFinite(boost.distance) || boost.distance <= 0)
        throw new Error('Set a positive boost distance.');
      if (
        !Number.isFinite(boost.brightness) ||
        boost.brightness <= brightness ||
        boost.brightness > 100
      )
        throw new Error('Boost brightness must exceed hallway brightness and stay within 100%.');
      result.boost = {
        sensorId: boost.sensorId,
        distance: boost.distance,
        brightness: boost.brightness,
      };
    }
    return result;
  });
}

export function profileFor(profiles, settings, preferred) {
  const match = (profile) =>
    profile.brightness === settings.brightness && profile.color === settings.color.toLowerCase();
  const current = profiles.find((profile) => profile.name === preferred);
  if (current && match(current)) return current.name;
  return profiles.find(match)?.name || 'custom';
}

// Approximate white points for RGB transmission. The controller handles its own white channels.
const whitePoints = [
  [1900, 255, 131, 0],
  [2200, 255, 146, 44],
  [2700, 255, 167, 87],
  [3000, 255, 177, 110],
  [3500, 255, 193, 140],
  [4000, 255, 206, 166],
  [4500, 255, 218, 187],
  [5000, 255, 228, 206],
  [5500, 255, 237, 222],
  [6000, 255, 246, 237],
  [6500, 255, 254, 250],
  [6550, 255, 255, 255],
  [7500, 229, 235, 255],
  [8500, 209, 222, 255],
  [10000, 191, 211, 255],
];

export function whiteColor(kelvin) {
  if (!Number.isFinite(kelvin) || kelvin < 1900 || kelvin > 10000)
    throw new Error('Choose a white temperature between 1900 and 10000 K.');
  const index = whitePoints.findIndex(([k]) => k >= kelvin);
  const low = whitePoints[Math.max(0, index - 1)];
  const high = whitePoints[index];
  const fraction = index === 0 ? 0 : (kelvin - low[0]) / (high[0] - low[0]);
  return (
    '#' +
    low
      .slice(1)
      .map((value, i) =>
        Math.round(value + (high[i + 1] - value) * fraction)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

export const whiteSteps = new Map([
  // Existing installations keep their exact warm tints until the slider is moved.
  ['#ffc58c', 3500],
  ['#ffb273', 3100],
  ['#ffb47c', 3200],
]);
for (let k = 1900; k <= 10000; k += 50) whiteSteps.set(whiteColor(k), k);
