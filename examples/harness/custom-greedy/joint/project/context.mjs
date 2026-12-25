export function selectRequest(prompt) {
  const requests = [...prompt.matchAll(/(\d+) times (\d+)/gi)];
  return requests[0]?.slice(1).map(Number);
}
