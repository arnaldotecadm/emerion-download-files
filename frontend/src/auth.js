import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Amplify } from "aws-amplify";
import { fetchAuthSession, signOut as amplifySignOut } from "aws-amplify/auth";
import { cognitoUserPoolsTokenProvider } from "aws-amplify/auth/cognito";
import { Hub } from "aws-amplify/utils";

const origin = window.location.origin;

// Cognito settings as given by the AWS console (react-oidc-context sample).
export const COGNITO_REGION = "eu-north-1";
export const COGNITO_USER_POOL_ID = "eu-north-1_uXmNSPq2g";
export const COGNITO_CLIENT_ID = "1e1du5qkrgdshg0ho6ni0irkh9";
export const COGNITO_IDENTITY_POOL_ID = "eu-north-1:07930b0c-af20-4c4f-a353-9827739aeccc";

// redirect_uri follows the address the app runs on (http://localhost:3000 under `yarn start`).
export const cognitoAuthConfig = {
  authority: `https://cognito-idp.${COGNITO_REGION}.amazonaws.com/${COGNITO_USER_POOL_ID}`,
  client_id: COGNITO_CLIENT_ID,
  identity_pool_id: COGNITO_IDENTITY_POOL_ID,
  redirect_uri: origin,
  response_type: "code",
  scope: "aws.cognito.signin.user.admin email openid phone profile",
};

const parseAuthority = (authority) => {
  const match = /cognito-idp\.([a-z0-9-]+)\.amazonaws\.com\/([a-z0-9-]+_[A-Za-z0-9]+)/.exec(authority || "");
  return { region: match?.[1], userPoolId: match?.[2] };
};

let configuredFor = null;
const configureAmplify = ({ authority, client_id, identity_pool_id }) => {
  const key = `${authority}|${client_id}|${identity_pool_id}`;
  if (configuredFor === key) return;
  const { userPoolId } = parseAuthority(authority);
  Amplify.configure({
    Auth: {
      Cognito: {
        userPoolId,
        userPoolClientId: client_id,
        identityPoolId: identity_pool_id,
        allowGuestAccess: true,
        signUpVerificationMethod: "code",
        loginWith: { email: true },
      },
    },
  });
  configuredFor = key;
};

// Temporary AWS credentials + identity id from the Identity Pool (guest or signed-in).
// Kept separate from the user-pool tokens so an Identity Pool problem never signs the user out.
const loadIdentity = async (forceRefresh) => {
  try {
    const session = await fetchAuthSession({ forceRefresh });
    return { identityId: session.identityId || null, credentials: session.credentials || null, identityError: null };
  } catch (e) {
    console.warn("[auth] Identity Pool credentials unavailable:", e?.name, e?.message);
    return { identityId: null, credentials: null, identityError: e?.message || String(e) };
  }
};

const SIGNED_OUT = { isLoading: false, isAuthenticated: false, user: null, identityId: null, credentials: null, identityError: null };

const AuthContext = createContext(null);

// Drop-in for react-oidc-context's AuthProvider: takes the same config props and exposes
// `useAuth()` with isLoading / isAuthenticated / user.{id_token, access_token, profile}.
// Sign-in and sign-up happen on our own /login page, straight against the Cognito user pool.
export function AuthProvider({ children, ...config }) {
  configureAmplify(config);
  const [state, setState] = useState({ ...SIGNED_OUT, isLoading: true });
  const timerRef = useRef(null);

  const refresh = useCallback(async (forceRefresh = false) => {
    clearTimeout(timerRef.current);
    try {
      let tokens = null;
      try {
        tokens = await cognitoUserPoolsTokenProvider.getTokens({ forceRefresh });
      } catch {
        tokens = null;
      }
      const idToken = tokens?.idToken;
      const identity = await loadIdentity(forceRefresh);
      if (!idToken) {
        setState({ ...SIGNED_OUT, ...identity });
        return;
      }
      setState({
        isLoading: false,
        isAuthenticated: true,
        user: {
          id_token: idToken.toString(),
          access_token: tokens?.accessToken?.toString(),
          profile: idToken.payload,
        },
        ...identity,
      });
      // Keep the token handed to VerticeHub fresh: renew a minute before it expires.
      const exp = Number(idToken.payload?.exp) * 1000;
      if (exp) {
        const wait = Math.max(exp - Date.now() - 60000, 5000);
        timerRef.current = setTimeout(() => refresh(true), wait);
      }
    } catch {
      setState(SIGNED_OUT);
    }
  }, []);

  useEffect(() => {
    refresh();
    const stop = Hub.listen("auth", ({ payload }) => {
      switch (payload.event) {
        case "signedIn":
        case "tokenRefresh":
          refresh();
          break;
        case "signedOut":
        case "tokenRefresh_failure":
          clearTimeout(timerRef.current);
          refresh(); // back to a guest identity from the Identity Pool
          break;
        default:
          break;
      }
    });
    return () => {
      stop();
      clearTimeout(timerRef.current);
    };
  }, [refresh]);

  const signOut = useCallback(async () => {
    try {
      await amplifySignOut();
    } catch {
      // local session is cleared even if the revoke call fails
    }
    clearTimeout(timerRef.current);
    await refresh();
  }, [refresh]);

  const settingsRef = useRef(config);
  const value = useMemo(
    () => ({ ...state, refresh, signOut, settings: settingsRef.current }),
    [state, refresh, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
};
