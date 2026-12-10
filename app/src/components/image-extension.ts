import { Node, mergeAttributes } from '@tiptap/core'
import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, Selection, SelectionRange } from '@tiptap/pm/state'
import type { Mappable } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { imageFile } from '@/helpers/note-files'
import { notesAPI } from '@/hooks/api.hooks'
import { useAppStore } from '@/store/app'

class ImageSelection extends Selection {
    visible = false

    static create(doc: ProseMirrorNode, positions: number[], fallback: number): Selection {
        const ranges = positions
            .filter((pos) => doc.nodeAt(pos)?.type.name === 'image')
            .sort((a, b) => a - b)
            .map((pos) => new SelectionRange(doc.resolve(pos), doc.resolve(pos + 1)))

        if (ranges.length > 1) return new ImageSelection(ranges[0].$from, ranges[0].$to, ranges)
        if (ranges.length === 1) return new NodeSelection(ranges[0].$from)

        const $pos = doc.resolve(fallback)
        return Selection.findFrom($pos, 1, true) || Selection.findFrom($pos, -1, true) || Selection.near($pos)
    }

    content() {
        return new Slice(Fragment.fromArray(this.ranges.map(({ $from }) => $from.nodeAfter)), 0, 0)
    }

    eq(other: Selection) {
        return (
            other instanceof ImageSelection &&
            other.ranges.length === this.ranges.length &&
            this.ranges.every(({ $from }, i) => $from.pos === other.ranges[i].$from.pos)
        )
    }

    map(doc: ProseMirrorNode, mapping: Mappable) {
        const mapped = this.ranges.map(({ $from }) => mapping.mapResult($from.pos))
        const positions = mapped.filter((pos) => !pos.deleted).map((pos) => pos.pos)

        return ImageSelection.create(doc, positions, mapped[0].pos)
    }

    toJSON() {
        return { type: 'blotImages', positions: this.ranges.map(({ $from }) => $from.pos) }
    }

    static fromJSON(doc: ProseMirrorNode, json: { positions: number[] }) {
        return ImageSelection.create(doc, json.positions, 0)
    }
}

Selection.jsonID('blotImages', ImageSelection)

export const copyWithImages = (view: EditorView, event: ClipboardEvent) => {
    if (!event.clipboardData || view.state.selection.empty) return false

    const slice = view.state.selection.content()
    const selected: { file: string; name: string }[] = []
    let imagesOnly = true
    slice.content.descendants((node) => {
        const file = node.type.name === 'image' && imageFile(node.attrs.src)
        if (file) selected.push({ file, name: node.attrs.alt || '' })
        else if (node.isLeaf) imagesOnly = false
    })
    if (!selected.length) return false

    if (imagesOnly) {
        event.preventDefault()
        const error = notesAPI().copyImageFiles(selected)
        if (error) useAppStore.getState().actions.setError(error)

        return true
    }

    const images = notesAPI().clipboardImages([...new Set(selected.map(({ file }) => file))])
    const { dom, text } = view.serializeForClipboard(slice)
    for (const image of dom.querySelectorAll('img')) {
        const source = image.getAttribute('src')
        if (!images[source]) continue

        image.dataset.blotSrc = source
        image.src = images[source]
    }

    event.clipboardData.setData('text/html', dom.innerHTML)
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()

    return true
}

export const NoteImage = Node.create({
    name: 'image',
    group: 'block',
    draggable: true,
    atom: true,
    addAttributes() {
        return { src: { default: null }, alt: { default: '' } }
    },
    parseHTML() {
        return [{ tag: 'img[src]', getAttrs: (element) => (imageFile(element.getAttribute('src') || '') ? {} : false) }]
    },
    renderHTML({ HTMLAttributes }) {
        return ['img', mergeAttributes(HTMLAttributes)]
    },
    addProseMirrorPlugins() {
        return [
            new Plugin({
                props: {
                    handleDOMEvents: {
                        mousedown: (view, event) => {
                            if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return false
                            if (!(event.target instanceof HTMLImageElement)) return false

                            const { doc, selection, tr } = view.state
                            const pos = view.posAtDOM(event.target, 0)
                            if (doc.nodeAt(pos)?.type.name !== 'image') return false

                            const positions =
                                selection instanceof ImageSelection ||
                                (selection instanceof NodeSelection && selection.node.type.name === 'image')
                                    ? selection.ranges.map(({ $from }) => $from.pos)
                                    : []
                            const next = positions.includes(pos)
                                ? positions.filter((p) => p !== pos)
                                : [...positions, pos]

                            event.preventDefault()
                            view.dispatch(tr.setSelection(ImageSelection.create(doc, next, pos)))
                            view.focus()
                            return true
                        },
                    },
                    decorations: ({ doc, selection }) => {
                        if (!(selection instanceof ImageSelection)) return null

                        const marks = selection.ranges.map(({ $from, $to }) =>
                            Decoration.node($from.pos, $to.pos, { class: 'is-image-selected' })
                        )
                        return DecorationSet.create(doc, marks)
                    },
                },
            }),
        ]
    },
})
