<script>
  import { rankFiles, splitHighlightParts } from './fuzzy.js';
  import {
    buildDirEntries,
    filesInScope,
    listDirScopes,
    parentDir,
  } from './model-tree.js';

  let { models = [], selected = '', disabled = false, onSelect } = $props();

  let dialog = $state();
  let searchEl = $state();
  let dirsEl = $state();
  let resultsEl = $state();
  let query = $state('');
  let dir = $state('');
  /** Which pane receives keyboard navigation and Enter: `'dirs'` or `'files'`. */
  let activePane = $state('dirs');
  let activeDir = $state(0);
  let activeFile = $state(0);

  const scopes = $derived(listDirScopes(models));
  const dirEntries = $derived(buildDirEntries(scopes, dir, query));
  const scoped = $derived(filesInScope(models, dir));
  const ranked = $derived(rankFiles(query, scoped));
  const fileMatches = $derived(ranked.filter((item) => item.matched));
  const label = $derived(selected || '—');
  const scopeLabel = $derived(dir || 'dist');

  const activeFilePath = $derived(fileMatches[activeFile]?.path);
  const activeDescendant = $derived.by(() => {
    if (activePane === 'dirs' && dirEntries[activeDir]) {
      return `model-dir-${activeDir}`;
    }
    if (activePane === 'files' && activeFilePath) {
      const idx = ranked.findIndex((item) => item.path === activeFilePath);
      if (idx !== -1) return `model-option-${idx}`;
    }
    return undefined;
  });

  const open = () => {
    if (disabled) return;
    query = '';
    dir = parentDir(selected);
    activePane = 'dirs';
    activeDir = 0;
    activeFile = 0;
    dialog.showModal();
    queueMicrotask(() => {
      if (dirsEl) dirsEl.scrollTop = 0;
      if (resultsEl) resultsEl.scrollTop = 0;
      searchEl?.focus();
    });
  };

  const close = () => {
    if (dialog?.open) dialog.close();
  };

  const choose = (path) => {
    onSelect?.(path);
    close();
  };

  const scrollSelectedIn = (container) => {
    queueMicrotask(() => {
      const options = container?.children;
      if (!options) return;
      for (const option of options) {
        if (
          option.getAttribute?.('aria-selected') === 'true' &&
          typeof option.scrollIntoView === 'function'
        ) {
          option.scrollIntoView({ block: 'nearest' });
          return;
        }
      }
    });
  };

  const scrollCurrentDir = (targetDir) => {
    queueMicrotask(() => {
      const options = dirsEl?.children;
      if (!options) return;
      for (const option of options) {
        if (
          option.dataset?.kind === 'dir' &&
          option.dataset?.dir === targetDir &&
          typeof option.scrollIntoView === 'function'
        ) {
          option.scrollIntoView({ block: 'nearest' });
          return;
        }
      }
    });
  };

  const selectDirEntry = (entry) => {
    dir = entry.dir;
    query = '';
    activeDir = 0;
    activeFile = 0;
    activePane = entry.kind === 'parent' ? 'dirs' : 'files';
    searchEl?.focus();
    queueMicrotask(() => {
      if (resultsEl) resultsEl.scrollTop = 0;
      if (entry.kind === 'parent') {
        if (dirsEl) dirsEl.scrollTop = 0;
      } else {
        scrollCurrentDir(entry.dir);
      }
      searchEl?.focus();
    });
  };

  $effect(() => {
    if (dirEntries.length === 0) activeDir = 0;
    else if (activeDir >= dirEntries.length) activeDir = dirEntries.length - 1;
    else if (activeDir < 0) activeDir = 0;

    if (fileMatches.length === 0) activeFile = 0;
    else if (activeFile >= fileMatches.length)
      activeFile = fileMatches.length - 1;
    else if (activeFile < 0) activeFile = 0;

    if (
      activePane === 'dirs' &&
      dirEntries.length === 0 &&
      fileMatches.length > 0
    ) {
      activePane = 'files';
    } else if (
      activePane === 'files' &&
      fileMatches.length === 0 &&
      dirEntries.length > 0
    ) {
      activePane = 'dirs';
    }
  });

  const onDialogKeydown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  const onSearchInput = () => {
    activeDir = 0;
    activeFile = 0;
    if (dirsEl) dirsEl.scrollTop = 0;
    if (resultsEl) resultsEl.scrollTop = 0;
  };

  const moveActive = (delta) => {
    if (activePane === 'dirs') {
      if (dirEntries.length === 0) return;
      activeDir = (activeDir + delta + dirEntries.length) % dirEntries.length;
      scrollSelectedIn(dirsEl);
    } else {
      if (fileMatches.length === 0) return;
      activeFile =
        (activeFile + delta + fileMatches.length) % fileMatches.length;
      scrollSelectedIn(resultsEl);
    }
  };

  const onSearchKeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') return;

    const ctrlOnly =
      event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const noMod =
      !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const keyLower = event.key.toLowerCase();

    if (
      (event.key === 'ArrowDown' && noMod) ||
      (ctrlOnly && keyLower === 'j')
    ) {
      event.preventDefault();
      moveActive(1);
      return;
    }

    if ((event.key === 'ArrowUp' && noMod) || (ctrlOnly && keyLower === 'k')) {
      event.preventDefault();
      moveActive(-1);
      return;
    }

    if (ctrlOnly && keyLower === 'h') {
      event.preventDefault();
      if (dirEntries.length > 0) {
        activePane = 'dirs';
        scrollSelectedIn(dirsEl);
      }
      return;
    }

    if (ctrlOnly && keyLower === 'l') {
      event.preventDefault();
      if (fileMatches.length > 0) {
        activePane = 'files';
        scrollSelectedIn(resultsEl);
      }
      return;
    }

    if (
      event.key === 'Tab' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      if (activePane === 'dirs' && fileMatches.length > 0) {
        activePane = 'files';
        scrollSelectedIn(resultsEl);
      } else if (activePane === 'files' && dirEntries.length > 0) {
        activePane = 'dirs';
        scrollSelectedIn(dirsEl);
      }
      return;
    }

    if (event.key === 'Enter' && noMod) {
      event.preventDefault();
      if (activePane === 'dirs') {
        const entry = dirEntries[activeDir];
        if (entry) selectDirEntry(entry);
      } else {
        const match = fileMatches[activeFile];
        if (match) choose(match.path);
      }
    }
  };
</script>

<button
  id="models"
  type="button"
  class="opener"
  aria-haspopup="dialog"
  aria-controls="model-picker"
  data-value={selected}
  data-count={models.length}
  title={selected}
  {disabled}
  onclick={open}
>
  {label}
</button>

<dialog
  id="model-picker"
  bind:this={dialog}
  aria-label="Select model"
  onkeydown={onDialogKeydown}
  onclose={() => {
    query = '';
  }}
>
  <div class="sheet">
    <header class="sheet-header">
      <h2>Model</h2>
      <button type="button" class="close" onclick={close}>Close</button>
    </header>

    <div class="search-row">
      <label class="search-label" for="model-search">Filter</label>
      <input
        id="model-search"
        bind:this={searchEl}
        bind:value={query}
        type="search"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        placeholder="Filter directories and models…"
        aria-controls="model-dirs model-results"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-activedescendant={activeDescendant}
        onkeydown={onSearchKeydown}
        oninput={onSearchInput}
      />
    </div>

    <div class="columns">
      <div
        class="pane dirs"
        class:pane-active={activePane === 'dirs'}
        data-pane="dirs"
      >
        <div class="pane-head">Directories</div>
        <div
          id="model-dirs"
          class="dir-list"
          role="listbox"
          aria-label="Directory"
          bind:this={dirsEl}
        >
          {#if dirEntries.length === 0}
            <p class="empty" role="status">No matching directories</p>
          {:else}
            {#each dirEntries as entry, index (entry.key)}
              {@const isCurrent = entry.kind === 'dir' && entry.dir === dir}
              {@const isActive = activePane === 'dirs' && index === activeDir}
              {@const parts = splitHighlightParts(entry.label, entry.indices)}
              <button
                id="model-dir-{index}"
                type="button"
                class="dir"
                class:parent={entry.kind === 'parent'}
                class:current={isCurrent}
                class:active={isActive}
                role="option"
                tabindex="-1"
                aria-selected={isActive}
                data-kind={entry.kind}
                data-dir={entry.kind === 'dir' ? entry.dir : undefined}
                data-target-dir={entry.dir}
                title={entry.kind === 'parent'
                  ? `Up to ${entry.hint}`
                  : entry.label}
                onmousedown={(event) => event.preventDefault()}
                onclick={() => selectDirEntry(entry)}
              >
                {#if entry.kind === 'parent'}
                  <span class="name">../</span>
                  <span class="dir-hint">{entry.hint}</span>
                {:else}
                  <span class="name">
                    {#if parts.prefix.length > 0}<span class="path-prefix"
                        >{#each parts.prefix as part, partIndex (partIndex)}{#if part.match}<mark
                              >{part.text}</mark
                            >{:else}{part.text}{/if}{/each}</span
                      >{/if}{#each parts.name as part, partIndex (partIndex)}{#if part.match}<mark
                          >{part.text}</mark
                        >{:else}{part.text}{/if}{/each}
                  </span>
                {/if}
              </button>
            {/each}
          {/if}
        </div>
      </div>

      <div
        class="pane files"
        class:pane-active={activePane === 'files'}
        data-pane="files"
      >
        <div class="pane-head" title={scopeLabel}>{scopeLabel}</div>
        <div
          id="model-results"
          class="results"
          role="listbox"
          aria-label="Models"
          bind:this={resultsEl}
        >
          {#if ranked.length === 0}
            <p class="empty" role="status">No models in this directory</p>
          {:else}
            {#each ranked as item, index (item.path)}
              {@const isActive =
                activePane === 'files' &&
                item.matched &&
                item.path === activeFilePath}
              {@const parts = splitHighlightParts(item.path, item.indices)}
              <button
                id="model-option-{index}"
                type="button"
                class="option"
                class:active={isActive}
                class:dimmed={!item.matched}
                role="option"
                tabindex="-1"
                aria-selected={isActive}
                data-index={index}
                data-path={item.path}
                data-kind="file"
                data-matched={item.matched}
                title={item.path}
                onclick={() => choose(item.path)}
              >
                <span class="name">
                  {#if parts.prefix.length > 0}<span class="path-prefix"
                      >{#each parts.prefix as part, partIndex (partIndex)}{#if part.match}<mark
                            >{part.text}</mark
                          >{:else}{part.text}{/if}{/each}</span
                    >{/if}{#each parts.name as part, partIndex (partIndex)}{#if part.match}<mark
                        >{part.text}</mark
                      >{:else}{part.text}{/if}{/each}
                </span>
              </button>
            {/each}
          {/if}
        </div>
      </div>
    </div>
  </div>
</dialog>

<style>
  .opener {
    display: block;
    width: 100%;
    min-height: 44px;
    padding: 8px 11px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--on-surface);
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
  }

  .opener:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    background: var(--accent-subtle);
  }

  .opener:disabled {
    opacity: 0.62;
    cursor: not-allowed;
  }

  dialog {
    width: 80vw;
    max-width: calc(100vw - 24px);
    height: min(85dvh, 960px);
    max-height: calc(100dvh - 24px);
    padding: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-top: 4px solid var(--accent);
    border-radius: 8px;
    background: var(--surface-raised);
    color: var(--on-surface);
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.45);
  }

  .sheet {
    display: flex;
    flex-direction: column;
    gap: 10px;
    height: 100%;
    min-height: 0;
    padding: 16px 18px;
    overflow: hidden;
  }

  .sheet-header {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  h2 {
    margin: 0;
    font-size: 17px;
    font-weight: 600;
    line-height: 1.3;
  }

  .close {
    min-height: 36px;
    padding: 6px 12px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--on-surface);
    cursor: pointer;
  }

  .close:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .search-row {
    flex: 0 0 auto;
  }

  .search-label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  #model-search {
    width: 100%;
    min-height: 44px;
    padding: 8px 11px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--on-surface);
  }

  #model-search:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    background: var(--accent-subtle);
  }

  .columns {
    display: grid;
    flex: 1 1 0;
    grid-template-columns: 3fr 7fr;
    grid-template-rows: minmax(0, 1fr);
    gap: 12px;
    min-height: 0;
    overflow: hidden;
  }

  .pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
  }

  .pane-head {
    flex: 0 0 auto;
    padding: 6px 11px;
    overflow: hidden;
    border-bottom: 2px solid var(--border);
    color: var(--muted);
    font-size: 12px;
    line-height: 1.4;
    letter-spacing: 0.04em;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pane.pane-active .pane-head {
    border-bottom-color: var(--accent);
    color: var(--on-surface);
    font-weight: 600;
  }

  .dir-list,
  .results {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    gap: 1px;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .dir,
  .option {
    display: flex;
    flex: 0 0 auto;
    gap: 8px;
    align-items: center;
    width: 100%;
    min-height: 34px;
    padding: 6px 11px 6px 8px;
    border: 0;
    border-left: 3px solid transparent;
    background: transparent;
    color: var(--on-surface);
    text-align: left;
    cursor: pointer;
  }

  .dir.parent {
    position: sticky;
    top: 0;
    z-index: 1;
    justify-content: space-between;
    border-bottom: 1px solid var(--border);
    background-color: var(--surface);
  }

  .dir-hint {
    flex: 0 1 auto;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dir.current {
    border-left-color: var(--muted);
    font-weight: 600;
  }

  .dir:hover,
  .option:hover:not(.dimmed) {
    background: var(--accent-subtle);
  }

  .dir.parent:hover {
    background-color: var(--surface);
    background-image: linear-gradient(
      var(--accent-subtle),
      var(--accent-subtle)
    );
  }

  .dir.active,
  .option.active {
    border-left-color: var(--accent);
    background: var(--accent-subtle);
  }

  .dir.parent.active {
    border-left-color: var(--accent);
    background-color: var(--surface);
    background-image: linear-gradient(
      var(--accent-subtle),
      var(--accent-subtle)
    );
  }

  .dir:focus-visible,
  .option:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .option.dimmed {
    color: var(--muted);
    opacity: 0.62;
  }

  .name {
    overflow: hidden;
    font-size: 0.875rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .path-prefix {
    color: var(--muted);
  }

  mark {
    padding: 0;
    background: transparent;
    color: var(--accent);
    font-weight: 600;
  }

  .empty {
    margin: 0;
    padding: 16px 11px;
    color: var(--muted);
    font-size: 0.875rem;
  }

  @media (max-width: 560px), (pointer: coarse) {
    .dir,
    .option {
      min-height: 40px;
      padding: 8px 11px 8px 8px;
    }
  }

  @media (max-width: 560px) {
    dialog {
      height: min(88dvh, 960px);
    }

    .columns {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(0, 38%) minmax(0, 1fr);
    }
  }
</style>
