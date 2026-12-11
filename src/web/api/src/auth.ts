export interface User {
  id: string;
  name: string;
}

export const LOCAL_USER: User = { id: 'local', name: 'Local developer' };

const OBJECT_ID = 'http://schemas.microsoft.com/identity/claims/objectidentifier';

interface Principal {
  claims?: { typ?: string; val?: string }[];
  userId?: string;
  userDetails?: string;
}

/**
 * Read the user from the x-ms-client-principal header that Azure Container Apps
 * authentication adds. Returns the local developer when the header is absent.
 */
export function userFromPrincipal(header: string | string[] | undefined): User {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return LOCAL_USER;
  let principal: Principal;
  try {
    principal = JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as Principal;
  } catch {
    return LOCAL_USER;
  }
  const claim = (...types: string[]) => principal.claims?.find((c) => c.typ && types.includes(c.typ))?.val;
  const id = claim(OBJECT_ID, 'oid') ?? principal.userId;
  const name = claim('name') ?? claim('preferred_username') ?? principal.userDetails;
  if (!id) return LOCAL_USER;
  return { id, name: name ?? 'Signed-in user' };
}
