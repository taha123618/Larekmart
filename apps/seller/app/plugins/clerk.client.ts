import { clerkPlugin } from "@clerk/vue";

export default defineNuxtPlugin((nuxtApp) => {
  const config = useRuntimeConfig();
  const publishableKey = config.public.clerkPublishableKey;

  if (publishableKey) {
    // @clerk/vue types clerkPlugin against its own Vue copy, which does not
    // match the Vue runtime instance used by the Nuxt app.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    nuxtApp.vueApp.use(clerkPlugin as any, {
      publishableKey,
    });
  }
});
