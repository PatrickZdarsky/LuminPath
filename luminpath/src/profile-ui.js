import { api } from './hardware.js';
import { whiteColor, whiteSteps, validateProfiles } from './profiles.js';

const $ = (id) => document.getElementById(id);

export function profileOptions(select, profiles, selected) {
  const names = [...profiles.map((profile) => profile.name), 'custom'];
  if (names.some((name, i) => select.options[i]?.value !== name) || select.length !== names.length)
    select.replaceChildren(...names.map((name) => new Option(name, name)));
  select.value = names.includes(selected) ? selected : 'custom';
}

export function colorPicker(container, onChange = () => {}) {
  const picker = $('color-picker').content.firstElementChild.cloneNode(true);
  const slider = picker.querySelector('input[type=range]');
  const rgb = picker.querySelector('input[type=color]');
  const label = picker.querySelector('output');
  const toggle = picker.querySelector('button');
  const white = picker.querySelector('.white-controls');
  container.append(picker);
  function showWhite(enabled) {
    white.hidden = !enabled;
    rgb.hidden = enabled;
    toggle.textContent = enabled ? 'RGB' : 'White';
  }
  function updateWhite() {
    label.textContent = slider.value + ' K';
    rgb.value = whiteColor(slider.valueAsNumber);
    onChange(rgb.value);
  }
  slider.oninput = updateWhite;
  rgb.oninput = () => onChange(rgb.value);
  toggle.onclick = () => {
    showWhite(white.hidden);
    if (!white.hidden) updateWhite();
  };
  return {
    set(color) {
      if (rgb.value === color.toLowerCase() && label.textContent) return;
      rgb.value = color;
      const temperature = whiteSteps.get(rgb.value);
      slider.value = temperature || 3500;
      label.textContent = slider.value + ' K';
      showWhite(Boolean(temperature));
    },
  };
}

export function setupProfiles(getProfiles, getSettings, getSensors, onSaved) {
  const dialog = $('profiles-dialog');
  const rows = $('profile-rows');
  let previous;
  function add(profile) {
    const row = $('profile-row').content.firstElementChild.cloneNode(true);
    const [name, brightness] = row.querySelectorAll('input');
    name.value = profile.name;
    brightness.value = profile.brightness;
    const picker = colorPicker(row.querySelector('.profile-color'));
    picker.set(profile.color);
    const toggle = row.querySelector('.boost-toggle input');
    const fields = row.querySelector('fieldset');
    const sensor = fields.querySelector('select');
    sensor.add(new Option('Choose a sensor…', ''));
    for (const item of getSensors()) sensor.add(new Option(item.name, item.id));
    const boost = profile.boost;
    if (boost && ![...sensor.options].some((option) => option.value === boost.sensorId))
      sensor.add(new Option('Missing sensor — choose another', boost.sensorId));
    sensor.value = boost?.sensorId || '';
    const [peak, reach] = fields.querySelectorAll('input');
    peak.value = boost?.brightness ?? Math.min(100, Math.max(8, profile.brightness + 1));
    reach.value = boost?.distance ?? 2;
    toggle.checked = Boolean(boost);
    toggle.onchange = () => {
      fields.hidden = fields.disabled = !toggle.checked;
    };
    toggle.onchange();
    row.querySelector('button').onclick = () => row.remove();
    rows.append(row);
    return name;
  }
  $('edit-profiles').onclick = () => {
    previous = getProfiles();
    rows.replaceChildren();
    previous.forEach(add);
    $('profiles-error').textContent = '';
    dialog.showModal();
  };
  $('add-profile').onclick = () => add({ ...getSettings(), name: '' }).focus();
  $('profiles-close').onclick = $('profiles-cancel').onclick = () => dialog.close();
  $('profiles-form').onsubmit = async (event) => {
    event.preventDefault();
    const save = $('profiles-save');
    if (save.disabled) return;
    save.disabled = true;
    try {
      const profiles = validateProfiles(
        [...rows.children].map((row) => {
          const [name, brightness] = row.querySelectorAll('input');
          const fields = row.querySelector('fieldset');
          const [peak, reach] = fields.querySelectorAll('input');
          return {
            boost: fields.disabled
              ? undefined
              : {
                  sensorId: fields.querySelector('select').value,
                  brightness: peak.valueAsNumber,
                  distance: reach.valueAsNumber,
                },
            name: name.value,
            brightness: brightness.valueAsNumber,
            color: row.querySelector('input[type=color]').value,
          };
        }),
      );
      const status = await api('/api/ha/profiles', { profiles, previous });
      onSaved(status);
      dialog.close();
    } catch (error) {
      $('profiles-error').textContent = error.message;
    } finally {
      save.disabled = false;
    }
  };
}
