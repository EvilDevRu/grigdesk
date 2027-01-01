// Изолированный CLI voice для тестов службы: каталог и WAV не требуют сети/моделей.
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * У двух темпов разные длительность и огибающая, чтобы тест заметил передачу
 * в сцену соседнего дубля. Для остальных проверок сохраняем постоянную амплитуду.
 */
function sampleWave(seconds, pulse = 0) {
  const rate = 48000;
  const samples = Math.round(rate * seconds);
  const bytes = Buffer.alloc(44 + samples * 2);

  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);

  for (let index = 0; index < samples; index += 1) {
    const t = index / rate;
    const phrase = t * pulse;
    const gain = pulse ? Math.abs(Math.sin(phrase * 4 + Math.sin(phrase * 3)))
      * (0.25 + 0.75 * Math.abs(Math.sin(phrase * 15))) * Math.abs(Math.sin(phrase * 29)) : 1;

    bytes.writeInt16LE(Math.round(Math.sin(t * 330 * 2 * Math.PI) * 8192 * gain), 44 + index * 2);
  }

  return bytes;
}

/**
 * Настоящий процесс CLI получает argv, пишет трассу и возвращает валидный WAV.
 * Готовность задаёт тест; ни облако, ни установщик Python здесь не запускаются.
 */
export async function createFakeShowcaseVoice(root, {
  ready = ['silero'], wav = null, russian = false,
} = {}) {
  const bin = path.join(root, 'fake-voice');
  const marker = path.join(root, 'voice-marker');
  const wave = wav ?? `${marker}.wav`;

  await mkdir(root, { recursive: true });

  const fast = !wav && russian ? wave + '.fast' : wave;

  if (!wav) {
    await writeFile(wave, russian ? sampleWave(4.2, 1) : sampleWave(1.5));

    if (russian) {
      await writeFile(fast, sampleWave(3.2, 1.3));
    }
  }

  const source = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const marker = ${JSON.stringify(marker)};
const ready = new Set(${JSON.stringify(ready)});
const wave = ${JSON.stringify(wave)};
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const service = args.includes('--service') ? flag('--service') : 'model-studio';
const engine = flag('--engine');
fs.appendFileSync(marker + '.argv', JSON.stringify(args) + '\\n');
const rows = [
  { id: 'qwen', service, model: service === 'model-studio' ? 'qwen3-tts-flash' : 'qwen-audio-3.0-tts-plus' },
  { id: 'piper', service: null, model: 'irina' },
  { id: 'silero', service: null, model: 'v5_5_ru' },
];
const key = (row) => row.id === 'qwen'
  ? (row.service === 'model-studio' ? 'qwen-studio' : 'qwen-token') : row.id;
if (args[0] === 'version') { console.log('voice 0.1.0 (test)'); process.exit(0); }
if (args[0] === 'engines') {
  console.log(JSON.stringify(rows.map(row => ({ ...row,
    status: ready.has(key(row)) ? 'ready' : 'blocked',
    reason: ready.has(key(row)) ? '' : 'Движок не установлен или нет ключа.',
    install: 'Проверьте настройку voice.',
  }))));
} else if (args[0] === 'models') {
  console.log(JSON.stringify(rows.map(row => ({ ...row, capabilities: {
    languages: row.service === 'qwencloud-token' ? ['ru', 'zh', 'en'] : ['ru'],
    pace: row.service !== 'model-studio',
    stress: row.id === 'silero' || row.service === 'qwencloud-token',
    stressMode: row.service === 'qwencloud-token' ? 'experimental' : undefined,
    instruction: row.service === 'qwencloud-token',
    maxChars: 2000, formats: ['wav'],
  } }))));
} else if (args[0] === 'voices') {
  const row = rows.find(row => row.id === engine);
  const token = engine === 'qwen' && service === 'qwencloud-token';
  const russian = token && ${JSON.stringify(russian)};
  const local = engine === 'piper' ? 'irina' : 'xenia';
  const other = engine === 'qwen' ? 'Cherry' : local;
  const id = token ? russian ? 'longanhuan_v3.6' : 'longanlufeng' : other;
  const languages = token && !russian ? ['zh', 'en'] : ['ru'];
  console.log(JSON.stringify([{ id, name: russian ? 'Long An Huan' : id, languages, engine,
    available: ready.has(key(row)), reason: ready.has(key(row)) ? '' : 'Не установлен.',
  }]));
} else if (args[0] === 'generate') {
  const text = flag('--text');
  const out = flag('--out');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const fast = args.includes('--pace') && flag('--pace') === 'fast';
  fs.copyFileSync(fast ? ${JSON.stringify(fast)} : wave, out);
  fs.appendFileSync(marker + '.stdin', text + '\\n');
  fs.appendFileSync(marker + '.requests', JSON.stringify({ items: [{ text }], engine, service }) + '\\n');
  console.log(JSON.stringify({ file: out, ignoredDirections: [], warnings: [] }));
} else if (args[0] === 'install') {
  console.error('Пакет установлен.');
  console.log('{}');
} else { process.exit(2); }
`;

  await writeFile(bin, source, 'utf8');
  await chmod(bin, 0o755);

  return {
    voiceBin: bin,
    voiceDataDir: path.join(root, 'voice-data'),
    voiceCloudEnv: () => ({}),
    marker,
    stdin: `${marker}.stdin`,
    requests: `${marker}.requests`,
    calls: `${marker}.argv`,
  };
}
