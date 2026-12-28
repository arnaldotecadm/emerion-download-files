import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource';

/**
 * @see https://docs.amplify.aws/react/build-a-backend/ to add storage, functions, and more
 */
const backend = defineBackend({
  auth,
});

const cfnUserPool = backend.auth.resources.cfnResources.cfnUserPool;
cfnUserPool.usernameAttributes = ['email'];
cfnUserPool.autoVerifiedAttributes = ['email'];
cfnUserPool.mfaConfiguration = 'OFF';
cfnUserPool.policies = {
  passwordPolicy: {
    minimumLength: 8,
    requireLowercase: true,
    requireUppercase: true,
    requireNumbers: true,
    requireSymbols: false,
    temporaryPasswordValidityDays: 7,
  },
};
cfnUserPool.verificationMessageTemplate = {
  defaultEmailOption: 'CONFIRM_WITH_CODE',
  emailMessage: 'Your verification code is {####}',
  emailSubject: '(Emerion Download) -> Your verification code',
};

const cfnUserPoolClient =
  backend.auth.resources.cfnResources.cfnUserPoolClient;
cfnUserPoolClient.generateSecret = false;
cfnUserPoolClient.refreshTokenValidity = 30;
cfnUserPoolClient.readAttributes = ['email'];
cfnUserPoolClient.writeAttributes = ['email'];
