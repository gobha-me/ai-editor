import { mountWorkspace } from './workspace-ui.mjs';

(() => {
    const desktop = matchMedia('(min-width: 900px)');
    const coarsePointer = matchMedia('(pointer: coarse)');
    const workbench = document.querySelector('.workbench');
    const navigation = document.querySelector('.panel-nav');
    const layoutControls = document.querySelector('.layout-controls');
    const tabs = [...navigation.querySelectorAll('[role="tab"]')];
    const panes = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
    const editor = document.getElementById('editor-pane');
    const centerMinimum = 300;
    const sides = [
        { name: 'files', minimum: 156, defaultShare: .2, direction: 1 },
        { name: 'chat', minimum: 238, defaultShare: .35, direction: -1 },
    ];
    let activeTab = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');

    for (const side of sides) {
        side.pane = document.getElementById(`${side.name}-pane`);
        side.divider = workbench.querySelector(`[aria-controls="${side.pane.id}"]`);
        side.toggle = layoutControls.querySelector(`[aria-controls="${side.pane.id}"]`);
        side.share = side.defaultShare;
        side.collapsed = false;
    }

    const visibleSides = () => sides.filter(side => !side.collapsed);
    const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

    function availableWidth() {
        const gutter = parseFloat(getComputedStyle(workbench).getPropertyValue('--splitter-target'));
        return workbench.clientWidth - visibleSides().length * gutter;
    }

    function renderSizes() {
        const available = availableWidth();
        let remaining = available - centerMinimum;
        const visible = visibleSides();
        for (const [index, side] of visible.entries()) {
            const reserve = visible[index + 1]?.minimum ?? 0;
            side.width = clamp(Math.round(side.share * available), side.minimum, remaining - reserve);
            remaining -= side.width;
        }
        for (const side of sides) {
            workbench.style.setProperty(`--${side.name}-width`, `${side.collapsed ? 0 : side.width}px`);
            workbench.style.setProperty(`--${side.name}-gutter`, side.collapsed ? '0px' : 'var(--splitter-target)');
        }
        for (const side of visible) {
            side.maximum = side.width + remaining;
            side.divider.setAttribute('aria-valuemin', side.minimum);
            side.divider.setAttribute('aria-valuemax', side.maximum);
            side.divider.setAttribute('aria-valuenow', side.width);
            side.divider.setAttribute('aria-valuetext', `${side.width} pixels`);
        }
    }

    function resetWidths() {
        for (const side of sides) side.share = side.defaultShare;
        renderSizes();
    }

    function selectTab(index, moveFocus = false) {
        activeTab = index;
        tabs.forEach((tab, current) => {
            const selected = current === index;
            tab.setAttribute('aria-selected', selected);
            tab.tabIndex = selected ? 0 : -1;
            panes[current].classList.toggle('is-active', selected);
            if (!desktop.matches) panes[current].hidden = !selected;
        });
        if (moveFocus) tabs[index].focus();
    }

    function updateDesktopTabStops() {
        if (!desktop.matches) return;
        for (const pane of panes) {
            const overflows = pane.scrollHeight > pane.clientHeight || pane.scrollWidth > pane.clientWidth;
            pane.tabIndex = !pane.hidden && overflows ? 0 : -1;
        }
    }

    function renderLayout() {
        const wide = desktop.matches;
        const focused = document.activeElement;
        navigation.hidden = wide;
        layoutControls.hidden = !wide;
        panes.forEach((pane, index) => {
            if (wide) {
                pane.removeAttribute('role');
                pane.removeAttribute('aria-labelledby');
                pane.hidden = sides.some(side => side.pane === pane && side.collapsed);
            } else {
                pane.setAttribute('role', 'tabpanel');
                pane.setAttribute('aria-labelledby', tabs[index].id);
                pane.tabIndex = 0;
                pane.hidden = index !== activeTab;
            }
        });
        for (const side of sides) {
            side.divider.hidden = !wide || side.collapsed;
            side.toggle.setAttribute('aria-expanded', !side.collapsed);
        }
        if (wide) {
            renderSizes();
            updateDesktopTabStops();
            if (tabs.includes(focused) || panes.some(pane => pane.hidden && pane.contains(focused))) {
                const pane = panes[activeTab];
                (pane.hidden ? editor : pane).focus();
            }
        } else if (layoutControls.contains(focused) || sides.some(side => side.divider === focused)
            || panes.some(pane => pane.hidden && pane.contains(focused))) {
            tabs[activeTab].focus();
        }
    }

    for (const side of sides) {
        const { divider, direction } = side;
        let drag;

        function resize(width) {
            const next = clamp(width, side.minimum, side.maximum);
            const available = availableWidth();
            // Keep the other panel at its rendered width even after an earlier clamp.
            for (const other of visibleSides()) other.share = other.width / available;
            side.share = next / available;
            renderSizes();
        }

        side.toggle.addEventListener('click', () => {
            side.collapsed = !side.collapsed;
            renderLayout();
        });

        divider.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                resetWidths();
                return;
            }
            const step = event.shiftKey ? 32 : 8;
            const widths = {
                ArrowLeft: side.width - step * direction,
                ArrowRight: side.width + step * direction,
                Home: side.minimum,
                End: side.maximum,
            };
            if (!Object.hasOwn(widths, event.key)) return;
            event.preventDefault();
            resize(widths[event.key]);
        });

        divider.addEventListener('pointerdown', event => {
            if (!event.isPrimary || event.button !== 0) return;
            drag = { x: event.clientX, width: side.width };
            divider.setPointerCapture(event.pointerId);
            divider.focus({ preventScroll: true });
            workbench.classList.add('is-resizing');
        });

        divider.addEventListener('pointermove', event => {
            if (drag && divider.hasPointerCapture(event.pointerId)) {
                resize(drag.width + direction * (event.clientX - drag.x));
            }
        });

        divider.addEventListener('lostpointercapture', () => {
            drag = undefined;
            workbench.classList.remove('is-resizing');
        });

        divider.addEventListener('dblclick', resetWidths);
    }

    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => selectTab(index));
        tab.addEventListener('keydown', event => {
            const indexes = {
                ArrowLeft: (index + tabs.length - 1) % tabs.length,
                ArrowRight: (index + 1) % tabs.length,
                Home: 0,
                End: tabs.length - 1,
            };
            if (!Object.hasOwn(indexes, event.key)) return;
            event.preventDefault();
            selectTab(indexes[event.key], true);
        });
    });

    document.querySelector('.skip-link').addEventListener('click', event => {
        event.preventDefault();
        if (!desktop.matches) selectTab(panes.indexOf(editor));
        editor.focus();
    });

    function resizeDesktop() {
        if (desktop.matches) renderSizes();
    }

    desktop.addEventListener('change', renderLayout);
    coarsePointer.addEventListener('change', resizeDesktop);
    window.addEventListener('resize', resizeDesktop);
    renderLayout();

    const paneSizes = new ResizeObserver(updateDesktopTabStops);
    for (const pane of panes) {
        paneSizes.observe(pane);
        paneSizes.observe(pane.firstElementChild);
    }
    workbench.classList.add('is-ready');

    const files = sides[0];
    mountWorkspace({
        focusEditor(target) {
            if (!desktop.matches) selectTab(panes.indexOf(editor));
            target.focus();
        },
        focusFiles(target) {
            if (!desktop.matches) selectTab(panes.indexOf(files.pane));
            else if (files.collapsed) {
                files.collapsed = false;
                renderLayout();
            }
            target.focus();
        },
    });
})();
