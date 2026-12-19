(function (ns) {
    'use strict';

    class HelpModal {
        constructor() {
            this.modal = document.getElementById('help-modal');
            this.openBtn = document.getElementById('btn-help');
            this.closeBtn = document.getElementById('btn-close-help');
            this.lastFocused = null;

            this.bindEvents();
        }

        bindEvents() {
            if (this.openBtn) {
                this.openBtn.addEventListener('click', () => this.open());
            }
            if (this.closeBtn) {
                this.closeBtn.addEventListener('click', () => this.close());
            }
            if (this.modal) {
                this.modal.addEventListener('click', (e) => {
                    if (e.target === this.modal) {
                        this.close();
                    }
                });
            }
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && this.modal && !this.modal.hidden) {
                    this.close();
                }
            });
        }

        open() {
            if (!this.modal) return;
            this.lastFocused = document.activeElement;
            this.modal.hidden = false;
            document.body.classList.add('modal-open');
            if (this.closeBtn) this.closeBtn.focus();
        }

        close() {
            if (!this.modal) return;
            this.modal.hidden = true;
            document.body.classList.remove('modal-open');
            if (this.lastFocused && typeof this.lastFocused.focus === 'function') {
                this.lastFocused.focus();
            }
        }
    }

    ns.HelpModal = HelpModal;
})(window.ToiletSim = window.ToiletSim || {});
