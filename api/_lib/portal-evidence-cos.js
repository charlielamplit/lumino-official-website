import { evidenceConfigured } from "./portal-evidence-config.js";

export { evidenceConfigured };

export async function createCosEvidenceStore(env = process.env) {
  if (!evidenceConfigured(env)) {
    const error = new Error("Private evidence storage is not configured");
    error.code = "DEPENDENCY_UNAVAILABLE";
    throw error;
  }
  const { default: COS } = await import("cos-nodejs-sdk-v5");
  const cos = new COS({ SecretId: env.COS_SECRET_ID, SecretKey: env.COS_SECRET_KEY,
    ...(env.COS_SECURITY_TOKEN ? { SecurityToken: env.COS_SECURITY_TOKEN } : {}) });
  const scope = { Bucket: env.COS_BUCKET, Region: env.COS_REGION };
  return {
    put(key, bytes, mediaType) {
      return new Promise((resolve, reject) => cos.putObject({ ...scope, Key: key, Body: bytes,
        ContentType: mediaType, ContentDisposition: "attachment" }, (error) => error ? reject(error) : resolve()));
    },
    get(key) {
      return new Promise((resolve, reject) => cos.getObject({ ...scope, Key: key }, (error, data) => {
        if (error) return reject(error);
        const body = data?.Body;
        if (Buffer.isBuffer(body)) return resolve(body);
        if (typeof body === "string") return resolve(Buffer.from(body, "binary"));
        reject(new Error("Unexpected COS object body"));
      }));
    },
  };
}
