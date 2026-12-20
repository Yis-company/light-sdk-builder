// A cloned body can wait for its other reader. Cleanup must not delay replay or mask errors.
export function discardResponse(response: Response) {
  void response.body?.cancel().catch(() => {})
}
