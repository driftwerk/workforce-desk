# Contributing to Desk

Thanks for helping. This page covers how to get a working build, what we
expect from a pull request, and the licence terms contributions are accepted
under.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree
  the approach before you write the code.
- Security problems go through [SECURITY.md](SECURITY.md), never a public
  issue.
- Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

Contributions are licensed under the [PolyForm Shield License 1.0.0](LICENSE),
like the rest of Desk. By submitting a contribution you also grant the licensor
a perpetual, worldwide, royalty-free, irrevocable licence to use, modify,
sublicense and distribute it under any terms, including in commercial products
and services.

## Development setup

Desk needs the Workforce hub beside it: clone
[driftwerk/workforce](https://github.com/driftwerk/workforce) next to this
repository (the rich renderers come from its `packages/rich`). The
[README](README.md) has the build and run steps.

### The licences in the phone app

The iPhone app shows the licences of all that is in it. The build of its page
(`npm run phone:build`) finds those of the npm packages and fonts by itself.
Those of the Rust crates and of the speech library are kept in
`mobile/licences`. When a change, or an update, brings a crate the app didn't
have, CI's "Phone — lint and tests" fails and names it. Then run

```sh
mobile/scripts/licences.mjs crates
```

and commit `mobile/licences`. It wants the network,
[cargo-about](https://github.com/EmbarkStudios/cargo-about)
(`cargo install cargo-about@0.9.3 --locked --features cli`), and the hub beside this
repository in `workforce-public-desk`, at the commit `hub.ref` names. To build
the page as well, run `npm ci && npm run build` in the hub's `packages/rich`,
then `npm ci` here. After changing the speech library's version, run
`mobile/scripts/licences.mjs fetched`; without a word, the script writes them all.

## Pull requests

- Keep each pull request to one change, with tests for what it changes.
- Run the checks in the README before pushing; CI runs them too.
- Write commit messages as plain sentences that say what changed and why.
