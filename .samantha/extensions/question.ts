/**
 * Question tool.
 *
 * Lets the model ask the user a question with a list of options and get the answer back as the
 * result of the call, so it can continue in the same turn instead of ending the turn with a
 * question in plain text.
 *
 * The user can always type their own answer, and a question without options is asked as free
 * text. The answer comes back to the model in the same shape opencode uses:
 *
 *   User has answered your questions: "Which database?"="Postgres". You can now continue with the
 *   user's answers in mind.
 */

import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

const QuestionParams = Type.Object({
	questions: Type.Array(
		Type.Object({
			question: Type.String({ description: "The question to ask the user." }),
			header: Type.Optional(
				Type.String({ description: "Short label for the question, shown as the title of the dialog." }),
			),
			options: Type.Optional(
				Type.Array(
					Type.Object({
						label: Type.String({ description: "The choice the user can pick." }),
						description: Type.Optional(Type.String({ description: "What this choice means." })),
					}),
					{ description: "The choices. Without options the user answers with free text." },
				),
			),
		}),
		{ description: "The questions to ask. Ask one at a time, unless the questions are independent." },
	),
});

const OTHER_ANSWER = "Type your own answer";

const DESCRIPTION = `Use this tool when you need to ask the user something during execution. It lets you:
1. Clarify an ambiguous request before doing work that would be wasted on a wrong assumption.
2. Get a decision on an implementation choice.
3. Offer the user the directions they could take.

Usage notes:
- Give the options when there is a real choice to make. Without options the user answers in free text.
- If you recommend one option, put it first and mark it as recommended in its description.
- The user can always type their own answer, so do not add an option for that yourself.
- Ask one question at a time. Batch only the questions whose answers do not depend on each other.`;

const GUIDELINES = [
	"Use the question tool when a wrong assumption would waste real work, or when the user asked you to choose between options. Do not use it for anything you can find out yourself.",
	"Ask one question at a time. Batch only the questions whose answers do not depend on each other.",
	"Once the user answers, continue with their answer instead of asking again.",
];

interface QuestionDetails {
	questions: string[];
	answers: string[];
}

/** The answer to one question, or the reason there is none. */
interface Answer {
	answer?: string;
	dismissed: boolean;
}

/** Ask one question and return what the user chose or typed. */
async function askQuestion(
	question: { question: string; header?: string; options?: Array<{ label: string; description?: string }> },
	ctx: ExtensionToolContext,
): Promise<Answer> {
	const title = question.header ? `${question.header}: ${question.question}` : question.question;
	if (!question.options || question.options.length === 0) {
		const typed = await ctx.ui.input(title, "Your answer");
		if (typed === undefined) return { dismissed: true };
		const answer = typed.trim();
		return answer ? { answer, dismissed: false } : { dismissed: true };
	}

	const labels = question.options.map((option) => option.label);
	const choice = await ctx.ui.select(title, [...labels, OTHER_ANSWER]);
	if (choice === undefined) return { dismissed: true };
	if (choice !== OTHER_ANSWER) return { answer: choice, dismissed: false };

	const typed = await ctx.ui.input(title, "Your answer");
	if (typed === undefined) return { dismissed: true };
	const answer = typed.trim();
	return answer ? { answer, dismissed: false } : { dismissed: true };
}

/** The text the model receives as the result of the call. */
function formatAnswers(questions: Array<{ question: string }>, answers: Answer[]): string {
	const answered = questions
		.map((question, index) => `"${question.question}"="${answers[index]?.answer ?? "Unanswered"}"`)
		.join(", ");
	return `User has answered your questions: ${answered}. You can now continue with the user's answers in mind.`;
}

export default function questionExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "question",
		label: "question",
		description: DESCRIPTION,
		promptSnippet: "Ask the user a question with options",
		promptGuidelines: GUIDELINES,
		parameters: QuestionParams,
		// The user answers one dialog at a time, so the call must not run next to other calls.
		executionMode: "sequential",
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (!ctx.hasUI) {
				return {
					content: [
						{
							type: "text",
							text: "There is no interactive UI to ask the question. Do not retry this call. Ask the user in plain text and wait for their answer.",
						},
					],
					isError: true,
					details: undefined,
				};
			}

			const answers: Answer[] = [];
			for (const question of params.questions) {
				answers.push(await askQuestion(question, ctx));
			}

			const dismissed = answers.find((answer) => answer.dismissed);
			if (dismissed) {
				return {
					content: [
						{
							type: "text",
							text: "The user dismissed the question. Do not retry the same question. Continue with what you know, or ask in plain text what you need.",
						},
					],
					isError: true,
					details: undefined,
				};
			}

			const details: QuestionDetails = {
				questions: params.questions.map((question) => question.question),
				answers: answers.map((answer) => answer.answer ?? ""),
			};
			return {
				content: [{ type: "text", text: formatAnswers(params.questions, answers) }],
				details,
			};
		},
		renderCall(args, theme) {
			const questions = args.questions.map((question) =>
				question.header ? `${question.header}: ${question.question}` : question.question,
			);
			return new Text(
				theme.fg("toolTitle", theme.bold("question ")) + theme.fg("muted", questions.join(" | ")),
				0,
				0,
			);
		},
		renderResult(result, _options, theme) {
			const details = result.details as QuestionDetails | undefined;
			if (!details) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "", 0, 0);
			}
			const pairs = details.questions.map(
				(question, index) => `${theme.fg("muted", question)} → ${theme.fg("accent", details.answers[index] ?? "")}`,
			);
			return new Text(theme.fg("success", "✓ ") + pairs.join("\n"), 0, 0);
		},
	});
}
