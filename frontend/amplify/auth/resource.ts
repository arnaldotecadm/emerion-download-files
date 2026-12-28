import { defineAuth } from '@aws-amplify/backend';

/**
 * Define and configure your auth resource
 * @see https://docs.amplify.aws/gen2/build-a-backend/auth
 */
export const auth = defineAuth({
  name: 'emerion-download-files',
  loginWith: {
    email: true,
  },
  accountRecovery: 'EMAIL_ONLY',
  groups: ['ADMIN', 'USER', 'TRIAL'],
  multifactor: {
    mode: 'OFF',
  },
});
