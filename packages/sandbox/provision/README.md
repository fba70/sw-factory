# Agent image

The image that job sandboxes start from. `Dockerfile` builds it for `linux/amd64`, `base.sh` installs the agent tools and pins their versions, and the build fails when `base.sh verify` fails.

## One-time setup

1. Allow this repository's workflows to push to the Vercel Container Registry:

   ```sh
   vercel oidc-policies create --app vercel-container-registry --name push-agent-image \
     --issuer https://token.actions.githubusercontent.com \
     --claim aud=https://github.com/<github-owner> --claim repository=<github-owner>/<github-repo> \
     --access read-write --project <vercel-project>
   ```

2. Set two GitHub repository variables:
   - `VERCEL_TEAM_ID`: the team ID, `team_…`.
   - `VCR_REPOSITORY`: `vcr.vercel.com/<team>/<project>/factory-agent`.

## Build

The `Agent image` workflow (`.github/workflows/agent-image.yml`) runs on a push to `main` that changes this folder, and on demand. The tag is the commit's short sha plus a hash of `Dockerfile` and `base.sh`. A tag that the registry already has is not built again.

The job summary prints the line to set:

```sh
FACTORY_SANDBOX_IMAGE=vcr.vercel.com/<team>/<project>/factory-agent:<tag>
```

Set it on the Vercel project and redeploy. Sandboxes can use the image when the registry shows it as **Ready**.

## Build without GitHub Actions

This needs Docker with Buildx. In a checkout linked to the Vercel project:

```sh
vercel vcr login docker
vercel vcr build docker packages/sandbox/provision factory-agent:<tag> --push
```

## Check a live sandbox

A build cannot check the sandbox's kernel, its process limits or Chrome's own sandbox. In a sandbox started from the image, run as root:

```sh
bash /opt/factory/base.sh verify-live
```
