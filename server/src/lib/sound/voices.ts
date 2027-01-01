import { isRecord } from '../../../../shared/lib/objects.ts';
import { SHOWCASE_PACES, type ShowcasePace } from '../../../../shared/plugins/showcase/showcaseContracts.ts';
import { parseNarration } from '../../../../shared/plugins/showcase/showcaseNarration.ts';
import { ShowcaseError } from '../showcase/errors.ts';
import { unreadableFragments, type VoiceEngine } from '../showcase/voice/contract.ts';
import { SoundError } from './errors.ts';
import type { TakeSource } from './takes.ts';

/**
 * Каталог берём у того же voice, что и при сборке роликов. В ответ не включаем
 * окружение, путь установки, свободный текст диагностики и недоступных дикторов.
 */
async function profile(engine: VoiceEngine) {
  const doctor = await engine.doctor();
  const caps = engine.capabilities(null);
  const voices = doctor.status === 'ready' ? await engine.voices() : [];

  return {
    id: engine.id,
    ready: doctor.status === 'ready' && voices.some((item) => item.available),
    languages: caps.languages,
    pace: caps.pace,
    stress: caps.stress,
    experimental: caps.stressMode === 'experimental',
    instruction: caps.instruction === true,
    maxChars: caps.maxChars,
    voices: voices.filter((item) => item.available).map((item) => ({
      id: item.id,
      name: item.name,
      languages: item.languages ?? [item.language],
      ...(item.trialLanguages && { trialLanguages: item.trialLanguages }),
    })),
  };
}

/**
 * Обрыв пробы одного адаптера оставляет остальные голоса доступными.
 * Сохраняем явно настроенный тариф даже при отказе. Без такого выбора
 * предложим локальный голос или подписку, но не платный API.
 */
export async function voiceCatalog(engines: VoiceEngine[], preferred: string) {
  const items = await Promise.all(engines.map((engine) => profile(engine).catch(() => null)));
  const profiles = items.filter((item) => item !== null);
  const local = profiles.find((item) => item.ready && (item.id === 'silero' || item.id === 'piper'));

  return {
    profiles,
    preferred: preferred || local?.id || 'qwen-token',
  };
}

/**
 * Сверяем диктора вместе с языком и проверяем пределы до первого платного
 * действия. Инструкцию или темп нельзя молча потерять при смене движка.
 */
async function readSpeech(engines: VoiceEngine[], input: unknown) {
  if (!isRecord(input)) {
    throw new SoundError('bad_speech');
  }

  const { text, instruction, voice, language, pace } = input;
  const engine = engines.find((item) => item.id === input.engine);

  if (!engine || typeof text !== 'string' || typeof instruction !== 'string'
    || typeof language !== 'string' || typeof pace !== 'string'
    || !SHOWCASE_PACES.includes(pace as ShowcasePace) || !text.trim()
    || /[\u0000]/u.test(text + instruction) || text.startsWith('--') || instruction.startsWith('--')) {
    throw new SoundError('bad_speech');
  }

  const current = await profile(engine).catch(() => null);
  const speaker = current?.voices.find((item) => item.id === voice);

  if (!current?.ready || !speaker || !current.languages.includes(language)
    || (!speaker.languages.includes(language) && !speaker.trialLanguages?.includes(language))) {
    throw new SoundError('voice_unavailable', 409);
  }

  const parsed = parseNarration(text);
  const caps = engine.capabilities(speaker.id);

  if (text.length > caps.maxChars || instruction.length > 1200
    || (instruction && !caps.instruction) || (pace !== 'normal' && !caps.pace)
    || (parsed.stresses.length && !caps.stress)) {
    throw new SoundError('bad_speech');
  }

  if (unreadableFragments(text, caps.unreadable).length) {
    throw new SoundError('unreadable');
  }

  return {
    engine,
    speaker,
    parsed,
    language,
    pace: pace as ShowcasePace,
    instruction,
  };
}

/**
 * Синтезирует один дубль с конкретным сервисом и голосом. При отказе нет
 * автоповтора или подстановки более дорогого источника вместо подписки.
 */
export async function synthesize(
  engines: VoiceEngine[],
  input: unknown,
  outputDir: string,
  signal: AbortSignal,
): Promise<{ file: string; source: TakeSource }> {
  const { engine, speaker, parsed, language, pace, instruction } = await readSpeech(engines, input);

  signal.throwIfAborted();

  const candidate = await engine.synthesize({
    canonicalText: parsed.text,
    instruction,
    direction: {
      tone: null,
      pace,
      emphasis: [],
      pauses: [],
      stresses: parsed.stresses,
    },
    voiceRef: speaker.id,
    language,
  }, {
    outputDir,
    deadlineMs: 180_000,
    signal,
  }).catch((error: unknown) => {
    if (signal.aborted) {
      throw new SoundError('cancelled', 499);
    }

    if (error instanceof ShowcaseError && error.status === 409) {
      throw new SoundError('bad_speech', 409);
    }

    throw new SoundError('voice_failed', 502);
  });

  return {
    file: candidate.temporaryFile,
    source: {
      kind: 'speech',
      title: Array.from(parsed.text).slice(0, 100).join(''),
      engine: engine.id,
      voice: speaker.name,
      pace,
      language,
      warning: candidate.ignoredDirections.length > 0,
    },
  };
}
