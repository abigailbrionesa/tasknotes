import { App, Modal, Setting, Notice, TAbstractFile, TFile } from "obsidian";
import TaskNotesPlugin from "../main";
import { ICSEvent, TaskInfo, NoteInfo } from "../types";
import { ICSNoteCreationModal } from "./ICSNoteCreationModal";
import { openFileSelector } from "./FileSelectorModal";
import { SafeAsync } from "../utils/safeAsync";
import { TranslationKey } from "../i18n";
import { createTaskNotesLogger } from "../utils/tasknotesLogger";
import { showNotice } from "../ui/notifications";
import { CalendarProvider, ProviderCalendar, CalendarEventData } from "../services/CalendarProvider";

const tasknotesLogger = createTaskNotesLogger({ tag: "Modals/ICSEventInfoModal" });

export class ICSEventInfoModal extends Modal {
	private plugin: TaskNotesPlugin;
	private icsEvent: ICSEvent;
	private subscriptionName?: string;
	private relatedNotes: (TaskInfo | NoteInfo)[] = [];
	private translate: (key: TranslationKey, variables?: Record<string, unknown>) => string;
	private provider?: CalendarProvider;
	private onUpdate?: () => void;

	// Editable fields for provider events
	private editTitle: string;
	private editLocation: string;
	private editDescription: string;
	private editCalendarId: string;
	private availableCalendars: ProviderCalendar[] = [];

	constructor(app: App, plugin: TaskNotesPlugin, icsEvent: ICSEvent, subscriptionName?: string, onUpdate?: () => void) {
		super(app);
		this.plugin = plugin;
		this.icsEvent = icsEvent;
		this.subscriptionName = subscriptionName;
		this.onUpdate = onUpdate;
		this.translate = plugin.i18n.translate.bind(plugin.i18n);
		this.provider = plugin.calendarProviderRegistry?.findProviderForEvent(icsEvent);

		this.editTitle = icsEvent.title || "";
		this.editLocation = icsEvent.location || "";
		this.editDescription = icsEvent.description || "";
		this.editCalendarId = "";
	}

	async onOpen() {
		await this.renderContent();
	}

	private async renderContent() {
		const { contentEl } = this;
		contentEl.empty();

		await this.loadRelatedNotes();

		const isProviderEvent = !!this.provider;

		if (isProviderEvent) {
			// Load available calendars for provider events
			this.availableCalendars = this.provider!.getAvailableCalendars();
			const { calendarId } = this.provider!.extractEventIds(this.icsEvent);
			this.editCalendarId = calendarId;
		}

		// Header
		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.calendarEventHeading"))
			.setHeading();

		if (isProviderEvent) {
			await this.renderEditableFields(contentEl);
		} else {
			this.renderReadOnlyFields(contentEl);
		}

		// Related notes section
		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.relatedNotesHeading"))
			.setHeading();

		if (this.relatedNotes.length === 0) {
			new Setting(contentEl).setDesc(this.translate("modals.icsEventInfo.noRelatedItems"));
		} else {
			this.relatedNotes.forEach((note) => {
				const isTask = this.isTaskNote(note);
				const typeLabel = isTask
					? this.translate("modals.icsEventInfo.typeTask")
					: this.translate("modals.icsEventInfo.typeNote");
				new Setting(contentEl)
					.setName(note.title)
					.setDesc(`Type: ${typeLabel}`)
					.addButton((button) => {
						button.setButtonText("Open").onClick(async () => {
							await this.safeOpenFile(note.path);
							this.close();
						});
					});
			});
		}

		// Actions section
		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.actionsHeading"))
			.setHeading();

		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.createFromEventLabel"))
			.setDesc(this.translate("modals.icsEventInfo.createFromEventDesc"))
			.addButton((button) => {
				button.setButtonText("Create note").onClick(() => {
					this.openCreationModal();
				});
			})
			.addButton((button) => {
				button.setButtonText("Create task").onClick(async () => {
					await this.createTaskDirectly();
				});
			});

		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.linkExistingLabel"))
			.setDesc(this.translate("modals.icsEventInfo.linkExistingDesc"))
			.addButton((button) => {
				button.setButtonText("Link note").onClick(() => {
					void this.linkExistingNote();
				});
			})
			.addButton((button) => {
				button.setButtonText("Refresh").onClick(() => {
					void this.refreshRelatedNotes();
				});
			});

		// Provider-specific actions (Google Calendar, Microsoft Calendar, etc.)
		if (this.provider) {
			await this.renderProviderActions(contentEl);
		}
	}

	private renderReadOnlyFields(contentEl: HTMLElement) {
		// Event title
		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.titleLabel"))
			.setDesc(this.icsEvent.title || this.translate("ui.icsCard.untitledEvent"));

		// Calendar source
		if (this.subscriptionName) {
			new Setting(contentEl)
				.setName(this.translate("modals.icsEventInfo.calendarLabel"))
				.setDesc(this.subscriptionName);
		}

		// Date/time
		this.renderDateTimeSetting(contentEl);

		// Location
		if (this.icsEvent.location) {
			new Setting(contentEl)
				.setName(this.translate("modals.icsEventInfo.locationLabel"))
				.setDesc(this.icsEvent.location);
		}

		// Description
		if (this.icsEvent.description) {
			new Setting(contentEl)
				.setName(this.translate("modals.icsEventInfo.descriptionLabel"))
				.setDesc(this.icsEvent.description);
		}

		// URL
		if (this.icsEvent.url) {
			const urlSetting = new Setting(contentEl).setName(
				this.translate("modals.icsEventInfo.urlLabel")
			);
			const link = urlSetting.descEl.createEl("a", {
				cls: "external-link",
				href: this.icsEvent.url,
				text: this.icsEvent.url,
			});
			link.setAttribute("target", "_blank");
		}
	}

	private async renderEditableFields(contentEl: HTMLElement) {
		// Title
		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.titleLabel"))
			.addText((text) => {
				text.setValue(this.editTitle).onChange((value) => {
					this.editTitle = value;
				});
			});

		// Calendar source + calendar picker
		const calendarSetting = new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.calendarLabel"));

		if (this.subscriptionName) {
			calendarSetting.setDesc(this.subscriptionName);
		}

		if (this.availableCalendars.length > 0) {
			calendarSetting.addDropdown((dropdown) => {
				this.availableCalendars.forEach((cal) => {
					dropdown.addOption(cal.id, cal.summary);
				});
				dropdown.setValue(this.editCalendarId).onChange((value) => {
					this.editCalendarId = value;
				});
			});
		}

		// Date/time (read-only for simplicity - user can click "Open in Google Calendar" to change)
		this.renderDateTimeSetting(contentEl);

		// Location
		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.locationLabel"))
			.addText((text) => {
				text.setValue(this.editLocation).onChange((value) => {
					this.editLocation = value;
				});
			});

		// Description
		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.descriptionLabel"))
			.addTextArea((text) => {
				text.setValue(this.editDescription).onChange((value) => {
					this.editDescription = value;
				});
			});
	}

	private renderDateTimeSetting(contentEl: HTMLElement) {
		const startDateStr =
			this.icsEvent.allDay && /^\d{4}-\d{2}-\d{2}$/.test(this.icsEvent.start)
				? this.icsEvent.start + "T00:00:00"
				: this.icsEvent.start;
		const startDate = new Date(startDateStr);
		let dateText = startDate.toLocaleDateString("en-US", {
			weekday: "long",
			year: "numeric",
			month: "long",
			day: "numeric",
		});

		if (!this.icsEvent.allDay) {
			dateText += ` at ${startDate.toLocaleTimeString()}`;

			if (this.icsEvent.end) {
				const endDateStr = /^\d{4}-\d{2}-\d{2}$/.test(this.icsEvent.end)
					? this.icsEvent.end + "T00:00:00"
					: this.icsEvent.end;
				const endDate = new Date(endDateStr);
				dateText += ` - ${endDate.toLocaleTimeString()}`;
			}
		}

		new Setting(contentEl)
			.setName(this.translate("modals.icsEventInfo.dateTimeLabel"))
			.setDesc(dateText);
	}

	private async renderProviderActions(contentEl: HTMLElement) {
		const { calendarId, eventId } = this.provider!.extractEventIds(this.icsEvent);

		new Setting(contentEl)
			.setName("Google Calendar actions")
			.setHeading();

		// Save changes button
		new Setting(contentEl)
			.setName("Save changes")
			.setDesc("Update event title, location, description, or move to a different calendar")
			.addButton((button) => {
				button.setButtonText("Save").onClick(async () => {
					await this.saveChanges(calendarId, eventId);
				});
			});

		if (this.icsEvent.url) {
			new Setting(contentEl)
				.setName("Open in Google Calendar")
				.setDesc("Edit this event in Google Calendar")
				.addButton((button) => {
					button.setButtonText("Open").onClick(() => {
						window.open(this.icsEvent.url!, "_blank");
					});
				});
		}

		new Setting(contentEl)
			.setName("Delete from Google Calendar")
			.setDesc("Permanently remove this event")
			.addButton((button) => {
				button.setButtonText("Delete").onClick(async () => {
					const confirmed = window.confirm(
						`Delete "${this.icsEvent.title}" from Google Calendar? This cannot be undone.`
					);
					if (!confirmed) return;

					try {
						await this.provider!.deleteEvent(calendarId, eventId);
						new Notice(`Deleted: ${this.icsEvent.title}`);
						this.onUpdate?.();
						this.close();
					} catch (error) {
						tasknotesLogger.error("Error deleting Google Calendar event:", {
							category: "provider",
							operation: "deleting",
							error,
						});
						new Notice("Failed to delete event. Check console for details.");
					}
				});
			});
	}

	private async saveChanges(calendarId: string, eventId: string) {
		if (!this.provider) return;

		// Build the update payload
		const updates: Partial<CalendarEventData> = {
			summary: this.editTitle,
		};

		if (this.editLocation !== (this.icsEvent.location || "")) {
			updates.location = this.editLocation || undefined;
		}
		if (this.editDescription !== (this.icsEvent.description || "")) {
			updates.description = this.editDescription || undefined;
		}

		const isNewCalendar = this.editCalendarId !== calendarId;

		try {
			if (isNewCalendar) {
				// Moving to a different calendar: create on new, delete from old
				const eventData: CalendarEventData = {
					summary: this.editTitle,
					location: this.editLocation || undefined,
					description: this.editDescription || undefined,
					start: this.parseEventDateTime(this.icsEvent.start, this.icsEvent.allDay),
					end: this.parseEventDateTime(this.icsEvent.end, this.icsEvent.allDay),
				};
				await this.provider.createEvent(this.editCalendarId, eventData);
				await this.provider.deleteEvent(calendarId, eventId);
				new Notice(`Moved "${this.editTitle}" to the selected calendar`);
			} else {
				// Same calendar: just update
				await this.provider.updateEvent(calendarId, eventId, updates);
				new Notice(`Updated: ${this.editTitle}`);
			}
			this.onUpdate?.();
			this.close();
		} catch (error) {
			tasknotesLogger.error("Error saving event changes:", {
				category: "provider",
				operation: "saving",
				error,
			});
			new Notice("Failed to save changes. Check console for details.");
		}
	}

	private parseEventDateTime(dateStr: string | undefined, allDay: boolean): { date?: string; dateTime?: string; timeZone?: string } {
		if (!dateStr) {
			// Default: 1-hour event starting at current time
			const now = new Date();
			if (allDay) {
				return { date: now.toISOString().slice(0, 10) };
			}
			return { dateTime: now.toISOString(), timeZone: "UTC" };
		}

		if (allDay) {
			const cleanDate = dateStr.slice(0, 10);
			return { date: cleanDate };
		}

		// For timed events, ensure we preserve the original dateTime
		// If the dateStr is already ISO-like, use it directly
		if (dateStr.includes("T") || dateStr.includes("Z") || dateStr.includes("+")) {
			return { dateTime: dateStr, timeZone: "UTC" };
		}

		return { dateTime: dateStr, timeZone: "UTC" };
	}

	private async loadRelatedNotes(): Promise<void> {
		const result = await SafeAsync.execute(
			() => this.plugin.icsNoteService.findRelatedNotes(this.icsEvent),
			{
				fallback: [],
				errorMessage: "Failed to load related notes",
				showNotice: false,
			}
		);
		this.relatedNotes = result || [];
	}

	private openCreationModal(): void {
		try {
			const modal = new ICSNoteCreationModal(this.app, this.plugin, {
				icsEvent: this.icsEvent,
				subscriptionName: this.subscriptionName || "Unknown Calendar",
				onContentCreated: (file: TFile, _info: NoteInfo) => {
					void (async () => {
						new Notice(this.translate("notices.icsNoteCreatedSuccess"));
						void this.refreshRelatedNotes();
						await this.safeOpenFile(file.path);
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
			new Notice(this.translate("notices.icsCreationModalOpenFailed"));
		}
	}

	private async linkExistingNote(): Promise<void> {
		await SafeAsync.execute(
			async () => {
				openFileSelector(
					this.plugin,
					(file) => {
						if (!(file instanceof TAbstractFile)) return;

						void SafeAsync.execute(
							async () => {
								await this.plugin.icsNoteService.linkNoteToICS(
									file.path,
									this.icsEvent
								);
								new Notice(
									this.translate("notices.icsNoteLinkSuccess", {
										fileName: file.name,
									})
								);
								void this.refreshRelatedNotes();
							},
							{
								errorMessage: "Failed to link note",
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
				errorMessage: "Failed to open note selection",
				noticeHandler: showNotice,
			}
		);
	}

	private async createTaskDirectly(): Promise<void> {
		await SafeAsync.execute(
			async () => {
				const result = await this.plugin.icsNoteService.createTaskFromICS(this.icsEvent);
				new Notice(
					this.translate("notices.icsTaskCreatedSuccess", {
						taskTitle: result.taskInfo.title,
					})
				);

				await this.safeOpenFile(result.file.path);
				void this.refreshRelatedNotes();
			},
			{
				errorMessage: "Failed to create task from ICS event",
				noticeHandler: showNotice,
			}
		);
	}

	private async refreshRelatedNotes(): Promise<void> {
		await SafeAsync.execute(
			async () => {
				await this.loadRelatedNotes();
				await this.renderContent();
				new Notice(this.translate("notices.icsRelatedItemsRefreshed"));
			},
			{
				errorMessage: "Failed to refresh related notes",
				noticeHandler: showNotice,
			}
		);
	}

	private isTaskNote(note: TaskInfo | NoteInfo): boolean {
		const taskTag = this.plugin.settings.taskTag;
		return note.tags?.includes(taskTag) || false;
	}

	private async safeOpenFile(filePath: string): Promise<void> {
		try {
			const file = this.app.vault.getAbstractFileByPath(filePath);
			if (file instanceof TFile) {
				await this.app.workspace.getLeaf().openFile(file);
			} else {
				new Notice(this.translate("notices.icsFileNotFound"));
				tasknotesLogger.error("Invalid file path or file not found:", {
					category: "provider",
					operation: "invalid-file-path-or-file-not-found",
					details: { value: filePath },
				});
			}
		} catch (error) {
			tasknotesLogger.error("Error opening file:", {
				category: "provider",
				operation: "opening-file",
				error: error,
			});
			new Notice(this.translate("notices.icsFileOpenFailed"));
		}
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}
