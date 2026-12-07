export function backoffSeconds(attempt: number, baseSeconds = 30, maxSeconds = 3600): number {
  const exponential = baseSeconds * Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(exponential, maxSeconds);
}
