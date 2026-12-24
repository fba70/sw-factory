// git exports these to hooks and `rebase --exec` children, and a test's own git calls would then write into this checkout.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_PREFIX"]) delete process.env[name];
