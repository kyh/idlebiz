import type { Mock } from "node:test";

/** Whether `logged`, a spy on `console.error`, heard a fault reported under `label`, as `report` logs one. */
export const faultReported = (logged: Mock<typeof console.error>, label: string) =>
  logged.mock.calls.some(
    ({ arguments: [said, fault] }) => said === `[${label}]` && fault instanceof Error,
  );
