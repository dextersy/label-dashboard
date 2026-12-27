import axios from 'axios';

/** Google OAuth settings shared by the dashboard login pages and spindly.app sign-in. */
export const getDashboardGoogleConfig = () => {
  const clientId = process.env.DASHBOARD_GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.DASHBOARD_GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const serverUrl = process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3000}`;
  return { clientId, clientSecret, redirectUri: `${serverUrl}/api/auth/dashboard/google/callback` };
};

export const buildDashboardGoogleUrl = (clientId: string, redirectUri: string, state: string): string => {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('access_type', 'online');
  return url.toString();
};

/** Trades Google's authorization code for the user's profile. */
export const fetchDashboardGoogleProfile = async (
  code: string
): Promise<{ sub: string; email: string; email_verified: boolean }> => {
  const config = getDashboardGoogleConfig();
  if (!config) throw new Error('Google Sign-In is not configured');
  const tokenRes = await axios.post('https://oauth2.googleapis.com/token', {
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: 'authorization_code',
  });
  const userInfoRes = await axios.get('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${tokenRes.data.access_token}` },
  });
  return userInfoRes.data;
};
