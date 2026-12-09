function busy(ms: number): void {
  const t = Date.now();
  while (Date.now() - t < ms);
}

export function handle(): number {
  busy(300);
  return 1;
}

handle();
