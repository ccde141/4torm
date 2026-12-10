export interface LatestRequest {
  isCurrent(): boolean;
}

export interface LatestRequestGuard {
  begin(): LatestRequest;
  capture(): LatestRequest;
  cancel(): void;
}

export function createLatestRequestGuard(): LatestRequestGuard {
  let version = 0;
  const capture = () => {
    const requestVersion = version;
    return { isCurrent: () => requestVersion === version };
  };
  return {
    begin() {
      version += 1;
      return capture();
    },
    capture,
    cancel() {
      version += 1;
    },
  };
}
