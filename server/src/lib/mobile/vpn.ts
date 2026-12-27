import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { isIP } from 'node:net';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export type RelayVpnReason = 'vpn_route_command' | 'vpn_route_timeout' | 'vpn_route_format'
  | 'vpn_route_device' | 'vpn_iface_mismatch' | 'vpn_not_tun' | 'vpn_iface_read' | 'vpn_iface_down';

export type RelayVpnGate = (ip: string, report?: (reason: RelayVpnReason) => void) => Promise<boolean>;

/**
 * Обычная связь получает только допуск. Мастер может узнать причину отказа
 * из той же проверки, без повторного запроса маршрута и передачи вывода ip.
 */
export const relayVpnGate: RelayVpnGate = async (ip, report) => {
  if (!isIP(ip)) {
    return false;
  }

  const reason = await routeFailure(ip);

  if (reason) {
    report?.(reason);

    return false;
  }

  return true;
};

/**
 * Проверяет маршрут до уже разрешённого числового адреса от имени владельца соединения.
 * Отключение стартовых ворот не разрешает публичное соединение мимо туннеля.
 */
async function routeFailure(ip: string): Promise<RelayVpnReason | null> {
  let stage: RelayVpnReason = 'vpn_route_command';

  try {
    const family = isIP(ip) === 6 ? '-6' : '-4';
    const args = ['-json', family, 'route', 'get', ip];

    if (process.getuid) {
      args.push('uid', String(process.getuid()));
    }

    const result = await execute('ip', args, {
      timeout: 1000,
      maxBuffer: 8192,
    });

    stage = 'vpn_route_format';

    const routes = JSON.parse(result.stdout);
    const iface = Array.isArray(routes) ? routes[0]?.dev : null;
    const expected = process.env.GRIGDESK_VPN_IFACE;

    if (typeof iface !== 'string' || !/^[A-Za-z0-9_.:+-]{1,15}$/.test(iface)) {
      return 'vpn_route_device';
    }

    if (expected && iface !== expected) {
      return 'vpn_iface_mismatch';
    }

    if (!expected) {
      stage = 'vpn_not_tun';
      await fs.access(`/sys/class/net/${iface}/tun_flags`);
    }

    stage = 'vpn_iface_read';

    const state = (await fs.readFile(`/sys/class/net/${iface}/operstate`, 'utf8')).trim();

    return state === 'up' || state === 'unknown' ? null : 'vpn_iface_down';
  } catch (error) {
    if (stage === 'vpn_route_command' && (error as { killed?: boolean })?.killed) {
      return 'vpn_route_timeout';
    }

    if (stage === 'vpn_not_tun' && (error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      return 'vpn_iface_read';
    }

    return stage;
  }
}
