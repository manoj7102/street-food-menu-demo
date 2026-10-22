export function authPurpose(nextStep) {
  return nextStep === "admin" ? "admin" : "customer";
}

export function buildAuthPayload(nextStep, fields) {
  return { ...fields, purpose: authPurpose(nextStep) };
}

export function shouldContinueAuthenticatedSession(nextStep, session) {
  if (!session?.authenticated) return false;
  return nextStep !== "admin" || session.isAdmin === true;
}
