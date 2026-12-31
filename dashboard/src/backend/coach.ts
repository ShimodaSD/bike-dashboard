// One question to Claude through the logger (logger/coach.py: it holds the API key and adds Garmin).
// Throws an Error with the text to show. `has`: the field an answer must carry.
export async function askLogger<T extends object>(path: '/coach' | '/coach/plan', question: unknown, has: keyof T): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(question) });
  } catch {
    throw new Error('The dashboard lost contact with the logger.');
  }
  const data = await res.json().catch(() => null) as (T & { error?: string }) | null;
  if (!res.ok || !data || data.error || !data[has]) throw new Error(data?.error || `The logger answered ${res.status}.`);
  return data;
}
