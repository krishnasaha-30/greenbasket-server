import { createRemoteJWKSet, errors, jwtVerify } from "jose";

export const ACCESS_TOKEN_AUDIENCE = "greenbasket-api";

let remoteJwks;
let jwksUrl;

function getAuthIssuer() {
  const authUrl =
    process.env.BETTER_AUTH_URL ||
    process.env.CLIENT_URL ||
    (process.env.NODE_ENV === "production" ? undefined : "http://localhost:3000");

  if (!authUrl) {
    throw new Error("BETTER_AUTH_URL must be configured on the API server.");
  }

  return new URL(authUrl).origin;
}

function getRemoteJwks(issuer) {
  const url = new URL("/api/auth/jwks", issuer).href;

  if (url !== jwksUrl) {
    remoteJwks = createRemoteJWKSet(new URL(url));
    jwksUrl = url;
  }

  return remoteJwks;
}

export async function verifyJwtClaims(token, jwks, issuer) {
  const { payload } = await jwtVerify(token, jwks, {
    algorithms: ["EdDSA"],
    audience: ACCESS_TOKEN_AUDIENCE,
    issuer,
  });

  return payload;
}

export async function verifyAccessToken(token) {
  const issuer = getAuthIssuer();
  return verifyJwtClaims(token, getRemoteJwks(issuer), issuer);
}

export function isInvalidAccessTokenError(error) {
  return error instanceof errors.JOSEError;
}
