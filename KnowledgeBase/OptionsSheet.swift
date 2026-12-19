import AppKit

/// "Opciones…" in System Settings: which scene each monitor shows. Built in code (no nib) so the
/// bundle keeps compiling with plain swiftc. Changes apply the next time the screensaver starts.
final class OptionsSheet: NSObject {
    private var window: NSWindow?
    private let layoutPopup = NSPopUpButton()
    private let samePopup = NSPopUpButton()
    private let customPopups = (0..<ProtectorScenes.customSlots).map { _ in NSPopUpButton() }
    private let folderLabel = NSTextField(labelWithString: "")
    private let activityURLField = NSTextField(string: "")
    private let activityTokenField = NSSecureTextField(string: "")
    private var sameRow: NSView?
    private var customRows: [NSView] = []

    private static let layoutTitles: [(ProtectorLayout, String)] = [
        (.auto, "Automático (según cuántos monitores haya)"),
        (.same, "La misma escena en todos"),
        (.custom, "Elegir por monitor"),
    ]
    private static let slotTitles = ["Monitor 1 (izquierda)", "Monitor 2", "Monitor 3"]

    /// Returns the sheet with the saved settings loaded into its controls.
    func prepared() -> NSWindow {
        let sheet = window ?? build()
        window = sheet
        diagnostic("options sheet opened")
        let settings = ProtectorSettings.load()
        layoutPopup.selectItem(at: Self.layoutTitles.firstIndex { $0.0 == settings.layout } ?? 0)
        select(samePopup, settings.sameScene)
        for (popup, scene) in zip(customPopups, settings.customScenes) { select(popup, scene) }
        activityURLField.stringValue = ActivitySource.url
        activityTokenField.stringValue = ActivitySource.token
        refresh()
        return sheet
    }

    private func showFolder() {
        folderLabel.stringValue = NotesFolder.displayPath ?? "Sin elegir"
    }

    private func build() -> NSWindow {
        let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 300),
                             styleMask: [.titled], backing: .buffered, defer: true)
        sheet.title = "Knowledge Base"

        let title = NSTextField(labelWithString: "Escenas por monitor")
        title.font = .boldSystemFont(ofSize: 13)
        let hint = NSTextField(wrappingLabelWithString:
            "Los monitores se cuentan de izquierda a derecha. Si tienes más de tres, se repite la secuencia.")
        hint.font = .systemFont(ofSize: 11)
        hint.textColor = .secondaryLabelColor

        layoutPopup.addItems(withTitles: Self.layoutTitles.map(\.1))
        layoutPopup.target = self
        layoutPopup.action = #selector(layoutChanged)
        for popup in [samePopup] + customPopups { fillScenes(popup) }

        let same = row("Escena", samePopup)
        let custom = zip(Self.slotTitles, customPopups).map { row($0, $1) }
        sameRow = same
        customRows = custom

        folderLabel.lineBreakMode = .byTruncatingMiddle
        folderLabel.textColor = .secondaryLabelColor
        folderLabel.widthAnchor.constraint(equalToConstant: 160).isActive = true
        let chooseFolder = NSButton(title: "Elegir…", target: self, action: #selector(chooseFolder))
        let folderControls = NSStackView(views: [folderLabel, chooseFolder])
        folderControls.orientation = .horizontal
        let folder = row("Carpeta de notas", folderControls)
        activityURLField.placeholderString = "Opcional: https://… (agentes y actividad)"
        activityTokenField.placeholderString = "Token de la fuente"
        for field in [activityURLField, activityTokenField] { field.widthAnchor.constraint(equalToConstant: 240).isActive = true }
        let activityURL = row("Fuente de actividad", activityURLField)
        let activityToken = row("Token", activityTokenField)
        activityURL.isHidden = !ProtectorConfig.usesNotesFolder
        activityToken.isHidden = !ProtectorConfig.usesNotesFolder

        let cancel = NSButton(title: "Cancelar", target: self, action: #selector(cancel))
        cancel.keyEquivalent = "\u{1b}"
        let ok = NSButton(title: "Aceptar", target: self, action: #selector(accept))
        ok.keyEquivalent = "\r"
        let buttons = NSStackView(views: [NSView(), cancel, ok])
        buttons.orientation = .horizontal

        // The retired console build reads a local console, not a folder.
        folder.isHidden = !ProtectorConfig.usesNotesFolder
        let stack = NSStackView(views: [title, folder, activityURL, activityToken, row("Modo", layoutPopup), same] + custom + [hint, buttons])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.edgeInsets = NSEdgeInsets(top: 20, left: 20, bottom: 20, right: 20)
        stack.setCustomSpacing(16, after: title)
        stack.setCustomSpacing(18, after: hint)
        stack.translatesAutoresizingMaskIntoConstraints = false
        sheet.contentView = NSView()
        sheet.contentView?.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: sheet.contentView!.topAnchor),
            stack.leadingAnchor.constraint(equalTo: sheet.contentView!.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: sheet.contentView!.trailingAnchor),
            stack.bottomAnchor.constraint(equalTo: sheet.contentView!.bottomAnchor),
            hint.widthAnchor.constraint(equalToConstant: 400),
            buttons.widthAnchor.constraint(equalToConstant: 400),
        ])
        return sheet
    }

    private func row(_ label: String, _ control: NSView) -> NSView {
        let text = NSTextField(labelWithString: label)
        text.alignment = .right
        text.widthAnchor.constraint(equalToConstant: 150).isActive = true
        if control is NSPopUpButton { control.widthAnchor.constraint(greaterThanOrEqualToConstant: 240).isActive = true }
        let row = NSStackView(views: [text, control])
        row.orientation = .horizontal
        row.spacing = 10
        return row
    }

    private func fillScenes(_ popup: NSPopUpButton) {
        popup.removeAllItems()
        for scene in ProtectorScenes.all {
            popup.addItem(withTitle: ProtectorScenes.titles[scene] ?? scene)
            popup.lastItem?.representedObject = scene
        }
    }

    private func select(_ popup: NSPopUpButton, _ scene: String) {
        popup.selectItem(at: ProtectorScenes.all.firstIndex(of: scene) ?? 0)
    }

    private func scene(of popup: NSPopUpButton) -> String {
        popup.selectedItem?.representedObject as? String ?? ProtectorScenes.defaultScene
    }

    private var selectedLayout: ProtectorLayout {
        Self.layoutTitles[max(0, layoutPopup.indexOfSelectedItem)].0
    }

    /// Only the controls that matter for the chosen mode are visible.
    private func refresh() {
        showFolder()
        sameRow?.isHidden = selectedLayout != .same
        for row in customRows { row.isHidden = selectedLayout != .custom }
    }

    @objc private func layoutChanged() { refresh() }

    @objc private func chooseFolder() {
        NotesFolder.choose(attachedTo: window) { [weak self] _ in self?.showFolder() }
    }

    @objc private func cancel() { close() }

    @objc private func accept() {
        ProtectorSettings(layout: selectedLayout, sameScene: scene(of: samePopup),
                          customScenes: customPopups.map { scene(of: $0) }).save()
        ActivitySource.save(url: activityURLField.stringValue, token: activityTokenField.stringValue)
        NotesScanner.invalidate()
        diagnostic("options saved: layout=\(selectedLayout.rawValue)")
        close()
    }

    private func close() {
        guard let window else { return }
        if let parent = window.sheetParent { parent.endSheet(window) } else { window.orderOut(nil) }
    }
}
