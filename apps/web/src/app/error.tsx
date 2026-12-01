"use client";

import { ErrorStatus } from "#/app/error-status.tsx";

const ErrorBoundary = ({ error, retry }: { error: unknown; retry: () => void }) => (
  <ErrorStatus
    error={error}
    description="An unexpected error occurred. Try again — if it keeps happening, the details are in the console."
    retry={retry}
  />
);

export default ErrorBoundary;
