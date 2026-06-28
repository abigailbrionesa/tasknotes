import { Notice, TAbstractFile, TFile, Menu, MenuItem } from "obsidian";
import TaskNotesPlugin from "../main";
import { ICSEvent } from "../types";
import { ICSEventInfoModal } from "../modals/ICSEventInfoModal";
import { ICSNoteCreationModal } from "../modals/ICSNoteCreationModal";
import { openFileSelector } from "../modals/FileSelectorModal";
import { SafeAsync } from "../utils/safeAsync";
import { ContextMenu } from "./ContextMenu";
import { createTaskNotesLogger } from "../utils/tasknotesLogger";
import { showNotice } from "../ui/notifications";
import { showConfirmationModal } from "../modals/ConfirmationModal";
import { CalendarProvider, ProviderCalendar } from "../services/CalendarProvider";

type SubmenuMenuItem = {
	setSubmenu(): Menu;
};

function getSubmenu(item: MenuItem): Menu {
	return (item as unknown as SubmenuMenuItem).setSubmenu();
}

const tasknotesLogger = createTaskNotesLogger({ tag: "Components/ICSEventContextMenu" });

export interface ICSEventContextMenuOptions {
	icsEvent: ICSEvent;
	plugin: TaskNotesPlugin;
	subscriptionName?: string;
	relatedNoteCount?: number;
	onUpdate?: () => void;
}

export class ICSEventContextMenu {
	private menu: ContextMenu;
	private options: ICSEventContextMenuOptions;

	constructor(options: ICSEventContextMenuOptions) {
		this.menu = new ContextMenu();
		this.options = options;
		this.buildMenu();
	}

	private t(key: string, params?: Record<string, string | number>): string {
		return this.options.plugin.i18n.translate(key, params);
	}

	private getLocale(): string {
		return this.options.plugin.i18n.getCurrentLocale() || "en";
	}

	private buildMenu(): void {
		const { icsEvent, plugin, subscriptionName } = this.options;

		// Open related note if event has exactly one
		if (typeof this.options.relatedNoteCount === "number" && this.options.relatedNoteCount === 1) {
			this.menu.addItem((item) =>
				item
					.setTitle(this.t("contextMenus.ics.openNote"))
					.setIcon("file-text")
					.onClick(async () => {
						const [note] = await plugin.icsNoteService.findRelatedNotes(icsEvent);
						if (note?.path) {
							const file = plugin.app.vault.getAbstractFileByPath(note.path);
							if (file instanceof TFile) {
								await plugin.app.workspace.getLeaf(true).openFile(file);
							}
						}
					})
			);
		}

		// Show details option
		this.menu.addItem((item) =>
			item
				.setTitle(this.t("contextMenus.ics.showDetails"))
				.setIcon("info")
				.onClick(() => {
					const modal = new ICSEventInfoModal(
						plugin.app,
						plugin,
						icsEvent,
						subscriptionName,
						this.options.onUpdate
					);
					modal.open();
				})
		);

		this.menu.addSeparator();

		// Create task from event
		this.menu.addItem((item) =>
			item
				.setTitle(this.t("contextMenus.ics.createTask"))
				.setIcon("check-circle")
				.onClick(async () => {
					await this.createTaskFromEvent();
				})
		);

		// Create note from event
		this.menu.addItem((item) =>
			item
				.setTitle(this.t("contextMenus.ics.createNote"))
				.setIcon("file-plus")
				.onClick(() => {
					this.createNoteFromEvent();
				})
		);

		// Link existing note
		this.menu.addItem((item) =>
			item
				.setTitle(this.t("contextMenus.ics.linkNote"))
				.setIcon("link")
				.onClick(() => {
					void this.linkExistingNote();
				})
		);

		this.menu.addSeparator();

		// Copy title option
		this.menu.addItem((item) =>
			item
				.setTitle(this.t("contextMenus.ics.copyTitle"))
				.setIcon("copy")
				.onClick(async () => {
					try {
						await navigator.clipboard.writeText(icsEvent.title);
						new Notice(this.t("contextMenus.ics.notices.copyTitleSuccess"));
					} catch {
						new Notice(this.t("contextMenus.ics.notices.copyFailure"));
					}
				})
		);

		// Copy location (if available)
		if (icsEvent.location) {
			this.menu.addItem((item) =>
				item
					.setTitle(this.t("contextMenus.ics.copyLocation"))
					.setIcon("map-pin")
					.onClick(async () => {
						try {
							await navigator.clipboard.writeText(icsEvent.location || "");
							new Notice(this.t("contextMenus.ics.notices.copyLocationSuccess"));
						} catch {
							new Notice(this.t("contextMenus.ics.notices.copyFailure"));
						}
					})
			);
		}

		// Copy URL option (if available)
		if (icsEvent.url) {
			this.menu.addItem((item) =>
				item
					.setTitle(this.t("contextMenus.ics.copyUrl"))
					.setIcon("external-link")
					.onClick(async () => {
						try {
							await navigator.clipboard.writeText(icsEvent.url || "");
							new Notice(this.t("contextMenus.ics.notices.copyUrlSuccess"));
						} catch {
							new Notice(this.t("contextMenus.ics.notices.copyFailure"));
						}
					})
			);
		}

		// Copy event details as markdown
		this.menu.addItem((item) =>
			item
				.setTitle(this.t("contextMenus.ics.copyMarkdown"))
				.setIcon("file-text")
				.onClick(async () => {
					const markdown = this.formatEventAsMarkdown();
					try {
						await navigator.clipboard.writeText(markdown);
						new Notice(this.t("contextMenus.ics.notices.copyMarkdownSuccess"));
					} catch {
						new Notice(this.t("contextMenus.ics.notices.copyFailure"));
					}
				})
		);

		// Delete / move actions
		const provider = this.getProviderForEvent();
		this.menu.addSeparator();

		// Move to calendar (only available for provider-backed events)
		if (provider) {
			this.menu.addItem((item) => {
				item
					.setTitle(this.t("contextMenus.ics.moveToCalendar"))
					.setIcon("calendar");
				const submenu = getSubmenu(item);
				const calendars = provider.getAvailableCalendars();
				const { calendarId: sourceCalendarId } = provider.extractEventIds(icsEvent);
				for (const cal of calendars) {
					if (cal.id === sourceCalendarId) continue;
					submenu.addItem((subItem) => {
						subItem
							.setTitle(cal.summary)
							.onClick(async () => {
								await this.moveEventToCalendar(provider, sourceCalendarId, cal);
							});
						// Replace icon with small low-opacity calendar name
						const itemEl = (subItem as unknown as { dom: HTMLElement }).dom;
						if (itemEl) {
							const iconEl = itemEl.querySelector(".menu-item-icon");
							if (iconEl) {
								iconEl.innerHTML = "";
								const label = iconEl.createSpan();
								label.textContent = cal.summary.substring(0, 4).trim().toLowerCase();
								label.style.fontSize = "9px";
								label.style.opacity = "0.45";
							}
						}
					});
				}
			});
		}

		// Delete event (available for all events)
		this.menu.addItem((item) =>
			item
				.setTitle(this.t("contextMenus.ics.deleteEvent"))
				.setIcon("trash-2")
				.onClick(async () => {
					if (provider) {
						await this.deleteEvent(provider);
					} else {
						new Notice(this.t("contextMenus.ics.notices.eventReadonly"));
					}
				})
		);
	}

	private async createTaskFromEvent(): Promise<void> {
		await SafeAsync.execute(
			async () => {
				const result = await this.options.plugin.icsNoteService.createTaskFromICS(
					this.options.icsEvent
				);
				new Notice(
					this.t("contextMenus.ics.notices.taskCreated", { title: result.taskInfo.title })
				);

				// Open the created task file
				const file = this.options.plugin.app.vault.getAbstractFileByPath(result.file.path);
				if (file instanceof TFile) {
					await this.options.plugin.app.workspace.getLeaf().openFile(file);
				}

				// Trigger update callback if provided
				if (this.options.onUpdate) {
					this.options.onUpdate();
				}
			},
			{
				errorMessage: this.t("contextMenus.ics.notices.taskCreateFailure"),
				noticeHandler: showNotice,
			}
		);
	}

	private createNoteFromEvent(): void {
		try {
			const modal = new ICSNoteCreationModal(this.options.plugin.app, this.options.plugin, {
				icsEvent: this.options.icsEvent,
				subscriptionName:
					this.options.subscriptionName || this.t("contextMenus.ics.subscriptionUnknown"),
				onContentCreated: (file: TFile) => {
					void (async () => {
						new Notice(this.t("contextMenus.ics.notices.noteCreated"));
						await this.options.plugin.app.workspace.getLeaf().openFile(file);

						// Trigger update callback if provided
						if (this.options.onUpdate) {
							this.options.onUpdate();
						}
					})();
				},
			});

			modal.open();
		} catch (error) {
			tasknotesLogger.error("Error opening creation modal:", {
				category: "provider",
				operation: "opening-creation-modal",
				error: error,
			});
			new Notice(this.t("contextMenus.ics.notices.creationFailure"));
		}
	}

	private async linkExistingNote(): Promise<void> {
		await SafeAsync.execute(
			async () => {
				openFileSelector(
					this.options.plugin,
					(file) => {
						if (!(file instanceof TAbstractFile)) return;

						void SafeAsync.execute(
							async () => {
								await this.options.plugin.icsNoteService.linkNoteToICS(
									file.path,
									this.options.icsEvent
								);
								new Notice(
									this.t("contextMenus.ics.notices.linkSuccess", {
										name: file.name,
									})
								);

								// Trigger update callback if provided
								if (this.options.onUpdate) {
									this.options.onUpdate();
								}
							},
							{
								errorMessage: this.t("contextMenus.ics.notices.linkFailure"),
								noticeHandler: showNotice,
							}
						);
					},
					{
						placeholder: "Search notes to link...",
						filter: "markdown",
					}
				);
			},
			{
				errorMessage: this.t("contextMenus.ics.notices.linkSelectionFailure"),
				noticeHandler: showNotice,
			}
		);
	}

	private formatEventAsMarkdown(): string {
		const { icsEvent, subscriptionName } = this.options;
		const lines: string[] = [];

		const title = icsEvent.title || this.t("contextMenus.ics.markdown.titleFallback");
		lines.push(`## ${title}`);
		lines.push("");

		if (subscriptionName) {
			lines.push(this.t("contextMenus.ics.markdown.calendar", { value: subscriptionName }));
		}

		const locale = this.getLocale();
		// For all-day events with date-only format (YYYY-MM-DD), append T00:00:00 to parse as local midnight
		const startDateStr =
			icsEvent.allDay && /^\d{4}-\d{2}-\d{2}$/.test(icsEvent.start)
				? icsEvent.start + "T00:00:00"
				: icsEvent.start;
		const startDate = new Date(startDateStr);
		const dateFormatter = new Intl.DateTimeFormat(locale, {
			weekday: "long",
			year: "numeric",
			month: "long",
			day: "numeric",
		});
		const timeFormatter = new Intl.DateTimeFormat(locale, {
			hour: "numeric",
			minute: "2-digit",
		});

		let dateText = dateFormatter.format(startDate);
		if (!icsEvent.allDay) {
			dateText += this.t("contextMenus.ics.markdown.at", {
				time: timeFormatter.format(startDate),
			});
			if (icsEvent.end) {
				const endDateStr = /^\d{4}-\d{2}-\d{2}$/.test(icsEvent.end)
					? icsEvent.end + "T00:00:00"
					: icsEvent.end;
				const endDate = new Date(endDateStr);
				dateText += ` - ${timeFormatter.format(endDate)}`;
			}
		}

		lines.push(this.t("contextMenus.ics.markdown.date", { value: dateText }));

		if (icsEvent.location) {
			lines.push(this.t("contextMenus.ics.markdown.location", { value: icsEvent.location }));
		}

		if (icsEvent.description) {
			lines.push("");
			lines.push(this.t("contextMenus.ics.markdown.descriptionHeading"));
			lines.push(icsEvent.description);
		}

		if (icsEvent.url) {
			lines.push("");
			lines.push(this.t("contextMenus.ics.markdown.url", { value: icsEvent.url }));
		}

		return lines.join("\n");
	}

	private getProviderForEvent(): CalendarProvider | undefined {
		return this.options.plugin.calendarProviderRegistry?.findProviderForEvent(
			this.options.icsEvent
		);
	}

	private async moveEventToCalendar(
		provider: CalendarProvider,
		sourceCalendarId: string,
		targetCalendar: ProviderCalendar
	): Promise<void> {
		const { icsEvent, onUpdate } = this.options;
		const { eventId } = provider.extractEventIds(icsEvent);

		await SafeAsync.execute(
			async () => {
				const isAllDay = icsEvent.allDay ?? false;
				const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
				const eventData: import("../services/CalendarProvider").CalendarEventData = {
					summary: icsEvent.title,
					description: icsEvent.description,
					start: isAllDay
						? { date: icsEvent.start.slice(0, 10) }
						: { dateTime: icsEvent.start, timeZone: localTimezone },
					end: icsEvent.end
						? isAllDay
							? { date: icsEvent.end.slice(0, 10) }
							: { dateTime: icsEvent.end, timeZone: localTimezone }
						: isAllDay
							? { date: icsEvent.start.slice(0, 10) }
							: { dateTime: icsEvent.start, timeZone: localTimezone },
					location: icsEvent.location,
				};

				await provider.createEvent(targetCalendar.id, eventData);
				await provider.deleteEvent(sourceCalendarId, eventId);
				new Notice(
					this.t("contextMenus.ics.notices.eventMoved", {
						calendar: targetCalendar.summary,
					})
				);
				if (onUpdate) onUpdate();
			},
			{
				errorMessage: this.t("contextMenus.ics.notices.moveFailure"),
				noticeHandler: showNotice,
			}
		);
	}

	private async deleteEvent(provider: CalendarProvider): Promise<void> {
		const { icsEvent, plugin, onUpdate } = this.options;
		const { calendarId, eventId } = provider.extractEventIds(icsEvent);

		const confirmed = await showConfirmationModal(plugin.app, {
			title: this.t("contextMenus.ics.deleteConfirmTitle"),
			message: this.t("contextMenus.ics.deleteConfirmMessage", {
				title: icsEvent.title,
			}),
			confirmText: this.t("contextMenus.ics.deleteConfirmButton"),
			isDestructive: true,
		});

		if (!confirmed) return;

		await SafeAsync.execute(
			async () => {
				await provider.deleteEvent(calendarId, eventId);
				new Notice(this.t("contextMenus.ics.notices.eventDeleted"));
				if (onUpdate) onUpdate();
			},
			{
				errorMessage: this.t("contextMenus.ics.notices.deleteFailure"),
				noticeHandler: showNotice,
			}
		);
	}

	public show(event: MouseEvent): void {
		this.menu.showAtMouseEvent(event);
	}

	public showAtElement(element: HTMLElement): void {
		this.menu.showAtPosition({
			x: element.getBoundingClientRect().left,
			y: element.getBoundingClientRect().bottom + 4,
		});
	}
}
