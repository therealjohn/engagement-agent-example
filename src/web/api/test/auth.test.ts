import { describe, expect, it } from 'vitest';
import { LOCAL_USER, userFromPrincipal } from '../src/auth.js';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');

describe('userFromPrincipal', () => {
  it('reads the object id and name claims from the Container Apps header', () => {
    const header = encode({
      auth_typ: 'aad',
      claims: [
        { typ: 'http://schemas.microsoft.com/identity/claims/objectidentifier', val: 'oid-123' },
        { typ: 'name', val: 'Avery Chen' },
        { typ: 'preferred_username', val: 'avery@contoso.com' },
      ],
    });
    expect(userFromPrincipal(header)).toEqual({ id: 'oid-123', name: 'Avery Chen' });
  });

  it('falls back to the local developer when the header is missing or malformed', () => {
    expect(userFromPrincipal(undefined)).toEqual(LOCAL_USER);
    expect(userFromPrincipal('not base64 json')).toEqual(LOCAL_USER);
    expect(userFromPrincipal(encode({ claims: [] }))).toEqual(LOCAL_USER);
  });
});
