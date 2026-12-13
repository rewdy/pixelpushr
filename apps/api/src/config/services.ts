import { createCognitoAuth } from "../auth/cognitoAuth";
import { createSesMailer, createSmtpMailer } from "../auth/mailer";
import type { AuthProvider } from "../auth/provider";
import { createLocalStorage } from "../media/localStorage";
import { createS3Storage } from "../media/storage";
import type { CommonConfig } from "./env";

const required = (value: string | undefined, name: string): string => {
  if (!value) throw new Error(`Missing validated API configuration: ${name}`);
  return value;
};

/** Configures identity provider, email and storage adapters for either database. */
export const createRuntimeServices = (
  config: CommonConfig,
  localAuth: (secret: string) => AuthProvider,
) => {
  const auth =
    config.AUTH_MODE === "cognito"
      ? createCognitoAuth(
          required(config.AWS_REGION, "AWS_REGION"),
          required(config.COGNITO_USER_POOL_ID, "COGNITO_USER_POOL_ID"),
          required(config.COGNITO_CLIENT_ID, "COGNITO_CLIENT_ID"),
        )
      : localAuth(required(config.LOCAL_AUTH_SECRET, "LOCAL_AUTH_SECRET"));
  const mailer =
    config.APP_ENV === "production"
      ? createSesMailer(
          required(config.AWS_REGION, "AWS_REGION"),
          required(config.MAIL_FROM, "MAIL_FROM"),
        )
      : createSmtpMailer(
          required(config.SMTP_URL, "SMTP_URL"),
          required(config.MAIL_FROM, "MAIL_FROM"),
        );
  const storage =
    config.MEDIA_STORAGE === "local"
      ? createLocalStorage(
          required(config.LOCAL_MEDIA_DIR, "LOCAL_MEDIA_DIR"),
          config.PUBLIC_WEB_URL,
          required(config.LOCAL_AUTH_SECRET, "LOCAL_AUTH_SECRET"),
        )
      : createS3Storage({
          region: config.AWS_REGION ?? "us-east-1",
          bucket: config.MEDIA_BUCKET,
          publicBaseUrl: required(config.MEDIA_PUBLIC_URL, "MEDIA_PUBLIC_URL"),
          endpoint: config.S3_ENDPOINT,
          accessKeyId: config.S3_ACCESS_KEY_ID,
          secretAccessKey: config.S3_SECRET_ACCESS_KEY,
        });
  return { auth, mailer, storage };
};
