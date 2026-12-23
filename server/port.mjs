// Use one parser for the server and the browser launcher so their URLs always agree.
export function resolvePort(args, environmentPort) {
  const index = args.indexOf('--port');
  if (index === -1 && !environmentPort) return 5517;
  const value = index === -1 ? environmentPort : args[index + 1];
  if (!/^\d+$/.test(value ?? '') || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('포트 번호는 1부터 65535까지의 숫자로 지정하세요. 예: --port 5520');
  }
  return Number(value);
}
