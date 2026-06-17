/**
 * Stub of the LLM config provider form (req-9, Task 4.2 will replace
 * this with the full implementation including form fields and submit
 * validation).
 */

import type { JSX } from "react";

export interface LlmConfigProviderFormProps {
	onClose: () => void;
	onSaved: (snapshot: import("../../shared/api").LlmConfigSnapshot) => void;
}

export function LlmConfigProviderForm({ onClose, onSaved: _onSaved }: LlmConfigProviderFormProps): JSX.Element {
	return (
		<div className="llm-config-modal-backdrop">
			<div className="llm-config-modal">
				<button type="button" onClick={onClose}>关闭</button>
			</div>
		</div>
	);
}