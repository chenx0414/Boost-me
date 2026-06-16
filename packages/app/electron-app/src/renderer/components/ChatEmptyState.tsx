import { memo, type JSX } from "react";
import { Search, Bell, Mail, Code, Clock, ChartLine, ArrowUpRight } from "lucide-react";

interface Suggestion {
	id: string;
	label: string;
	prompt: string;
	Icon: typeof Search;
}

const SUGGESTIONS: Suggestion[] = [
	{ id: "search", label: "搜索网络", prompt: "搜索一下今天的科技新闻并总结要点", Icon: Search },
	{ id: "reminder", label: "设置提醒", prompt: "每天早上 9 点提醒我查看邮件", Icon: Bell },
	{ id: "email", label: "总结邮件", prompt: "读取我最近的邮件并总结要点", Icon: Mail },
	{ id: "script", label: "写脚本", prompt: "写一个 Python 脚本批量重命名文件夹里的文件", Icon: Code },
	{ id: "cron", label: "定时任务", prompt: "排一个每天凌晨自动备份数据库的 cron 任务", Icon: Clock },
	{ id: "analyze", label: "分析数据", prompt: "分析这个 CSV 文件并给出关键洞察", Icon: ChartLine },
];

export interface ChatEmptyStateProps {
	onSelectSuggestion: (text: string) => void;
}

export const ChatEmptyState = memo(function ChatEmptyState({
	onSelectSuggestion,
}: ChatEmptyStateProps): JSX.Element {
	return (
		<div className="chat-empty" data-testid="chat-empty">
			<div className="chat-empty-eyebrow">
				<span>A blank page is also an idea</span>
			</div>
			<h1 className="chat-empty-title">
				今天我能帮你什么？
			</h1>
			<p className="chat-empty-sub">
				让我帮你写代码、回答问题、搜索网络、做更多事情
			</p>

			<div className="chat-empty-divider">Try a prompt</div>

			<div className="chat-empty-suggestions">
				{SUGGESTIONS.map(({ id, label, prompt, Icon }) => (
					<button
						key={id}
						type="button"
						className="chat-suggestion"
						onClick={() => onSelectSuggestion(prompt)}
						data-testid={`chat-suggestion-${id}`}
					>
						<Icon size={14} aria-hidden="true" />
						<span>{label}</span>
						<ArrowUpRight size={12} className="arrow" aria-hidden="true" />
					</button>
				))}
			</div>
		</div>
	);
});
