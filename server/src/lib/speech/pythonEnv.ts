import path from 'node:path';
import { existsSync, readdirSync } from 'node:fs';

/**
 * Изолирует HuggingFace-кэш каждого Python spawn внутри каталога GrigDesk.
 * Сигнатура с объектом не позволяет случайно перепутать base env и путь.
 */
function sitePackagesDir(pythonPath: string): string | null {
  if (!pythonPath || path.basename(path.dirname(pythonPath)) !== 'bin') {
    return null;
  }

  const venvDir = path.dirname(path.dirname(pythonPath));
  const libDir = path.join(venvDir, 'lib');

  try {
    const pythonDir = readdirSync(libDir)
      .filter((name) => /^python\d+\.\d+$/.test(name))
      .sort()
      .find((name) => existsSync(path.join(libDir, name, 'site-packages')));

    if (pythonDir) {
      return path.join(libDir, pythonDir, 'site-packages');
    }
  } catch {
    // Для ещё не созданного venv оставляем детерминированный fallback ниже.
  }

  return path.join(venvDir, 'site-packages');
}

/**
 * Каждый процесс Whisper использует кэш выбранной машины и библиотеки своего venv.
 * При повторной сборке окружения каталоги CUDA не должны дублироваться.
 */
export function pythonEnv({ mediaHfDir, pythonPath = '', baseEnv = process.env }: {
  mediaHfDir?: unknown;
  pythonPath?: string;
  baseEnv?: NodeJS.ProcessEnv;
} = {}): NodeJS.ProcessEnv {
  if (typeof mediaHfDir !== 'string' || mediaHfDir.length === 0) {
    throw new TypeError('mediaHfDir обязателен для Python spawn');
  }

  const env = { ...baseEnv };

  delete env.HF_HUB_CACHE;
  delete env.HUGGINGFACE_HUB_CACHE;
  env.HF_HOME = mediaHfDir;
  env.HF_XET_CACHE = path.join(mediaHfDir, 'xet');

  if (env.GRIGDESK_ANDROID_SPEECH_MODULES) {
    env.PYTHONPATH = env.GRIGDESK_ANDROID_SPEECH_MODULES;
  }

  const sitePackages = sitePackagesDir(pythonPath);

  if (sitePackages) {
    const cublasLib = path.join(sitePackages, 'nvidia', 'cublas', 'lib');
    const current = (env.LD_LIBRARY_PATH || '').split(path.delimiter).filter(Boolean);

    env.LD_LIBRARY_PATH = [cublasLib, ...current.filter((entry) => entry !== cublasLib)]
      .join(path.delimiter);
  }

  return env;
}
