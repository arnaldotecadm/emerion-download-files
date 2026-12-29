import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Amplify } from "aws-amplify";
import { fetchAuthSession, signOut as amplifySignOut } from "aws-amplify/auth";
import { Hub } from "aws-amplify/utils";

const origin = window.location.origin;

// Cognito settings, same shape as the AWS console sample (react-oidc-context).
// redirect_uri follows the address the app runs on: http://localhost:4173 under `vite preview`.
export const cognitoAuthConfig = {
  authority: "https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_uXmNSPq2g",
  client_id: "1e1du5qkrgdshg0ho6ni0irkh9",
  redirect_uri: origin,
  response_type: "code",
  scope: "aws.cognito.signin.user.admin email openid phone profile",
};

const parseAuthority = (authority) => {
  const match = /cognito-idp\.([a-z0-9-]+)\.amazonaws\.com\/([a-z0-9-]+_[A-Za-z0-9]+)/.exec(authority || "");
  return { region: match?.[1], userPoolId: match?.[2] };
};

let configuredFor = null;
const configureAmplify = ({ authority, client_id }) => {
  const key = `${authority}|${client_id}`;
  if (configuredFor === key) return;
  const { userPoolId } = parseAuthority(authority);
  Amplify.configure({
    Auth: {
      Cognito: {
        userPoolId,
        userPoolClientId: client_id,
        signUpVerificationMethod: "code",
        loginWith: { email: true },
      },
    },
  });
  configuredFor = key;
};

const SIGNED_OUT = { isLoading: false, isAuthenticated: false, user: null };

const AuthContext = createContext(null);

// Drop-in for react-oidc-context's AuthProvider: takes the same config props and exposes
// `useAuth()` with isLoading / isAuthenticated / user.{id_token, access_token, profile}.
// Sign-in and sign-up happen on our own /login page, straight against the Cognito user pool.
export function AuthProvider({ children, ...config }) {
  configureAmplify(config);
  const [state, setState] = useState({ isLoading: true, isAuthenticated: false, user: null });
  const timerRef = useRef(null);

  const refresh = useCallback(async (forceRefresh = false) => {
    clearTimeout(timerRef.current);
    try {
      const session = await fetchAuthSession({ forceRefresh });
      const idToken = session.tokens?.idToken;
      if (!idToken) {
        setState(SIGNED_OUT);
        return;
      }
      setState({
        isLoading: false,
        isAuthenticated: true,
        user: {
          id_token: idToken.toString(),
          access_token: session.tokens?.accessToken?.toString(),
          profile: idToken.payload,
        },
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
          setState(SIGNED_OUT);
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
    setState(SIGNED_OUT);
  }, []);

  const value = useMemo(() => ({ ...state, refresh, signOut, settings: config }), [state, refresh, signOut, config]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
};
