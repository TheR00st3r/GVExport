/**
 * Undo and redo for everything that changes the diagram
 *
 * @type {{}}
 */
const UndoHistory = {
    MAX_STEPS: 50,
    /** Fields that don't change the diagram, or that can't be restored by setting their value */
    IGNORED_FIELDS: ['time_token', 'folded_xrefs', 'auto_update', 'enable_graphviz', 'enable_debug_mode', 'save_settings_name',
        'settings_sort_order', 'only_save_diagram_settings', 'show_diagram_panel', 'click_action_indi', 'click_action_fam',
        'people-advanced-hidden', 'appearance-advanced-hidden', 'files-advanced-hidden', 'output_type'],
    /** Values of all fields by id, with the folded branches */
    current: null,
    undoSteps: [],
    redoSteps: [],

    init() {
        document.querySelector('[data-action="undo"]').addEventListener('click', () => this.undo());
        document.querySelector('[data-action="redo"]').addEventListener('click', () => this.redo());
        document.addEventListener('keydown', (e) => {
            // Text fields have their own undo
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.target.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"])')) return;
            const key = e.key.toLowerCase();
            if (key === 'y' || (key === 'z' && e.shiftKey)) {
                this.redo();
            } else if (key === 'z') {
                this.undo();
            } else {
                return;
            }
            e.preventDefault();
        });
        this.updateButtons();
    },

    getFields() {
        return [...form.elements].filter((field) => field.name.startsWith('vars[') && field.id && field.type !== 'file' && !this.IGNORED_FIELDS.includes(field.id));
    },

    takeSnapshot() {
        const fields = {};
        this.getFields().forEach((field) => {
            fields[field.id] = ['checkbox', 'radio'].includes(field.type) ? field.checked : field.value;
        });
        return {fields: fields, folds: [...Interactive.folds].sort()};
    },

    /**
     * Remember the state of the form, called whenever the diagram is updated
     */
    record() {
        const snapshot = this.takeSnapshot();
        if (this.current && JSON.stringify(this.current) !== JSON.stringify(snapshot)) {
            this.undoSteps.push(this.current);
            if (this.undoSteps.length > this.MAX_STEPS) this.undoSteps.shift();
            this.redoSteps = [];
        }
        this.current = snapshot;
        this.updateButtons();
    },

    undo() {
        this.move(this.undoSteps, this.redoSteps);
    },

    redo() {
        this.move(this.redoSteps, this.undoSteps);
    },

    move(from, to) {
        const snapshot = from.pop();
        if (!snapshot) return;
        to.push(this.current);
        Form.setFields(this.getFields().filter((field) => field.id in snapshot.fields).map((field) => [field, snapshot.fields[field.id]]));
        Interactive.folds = new Set(snapshot.folds);
        // Read back from the form, as this is what the next change is compared with
        this.current = this.takeSnapshot();
        if (!cartempty) Form.toggleCart(document.getElementById('usecart_yes').checked);
        refreshIndisFromXREFS(false);
        UI.contextMenu.clearContextMenu();
        updateRender();
    },

    updateButtons() {
        document.querySelector('[data-action="undo"]').disabled = this.undoSteps.length === 0;
        document.querySelector('[data-action="redo"]').disabled = this.redoSteps.length === 0;
    }
};
