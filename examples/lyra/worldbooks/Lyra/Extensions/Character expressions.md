---
strategy:
  type: selective
---
Purpose: expression images and labels, how the expression is chosen, costumes, commands

Character Expressions shows a picture of the character next to the chat that changes with the character's mood: joy, anger, surprise and so on. It is set up under Extensions → Character Expressions, with the character's chat open.

## Images

Images can be uploaded one at a time or imported together, as several files or a ZIP with the images at its root. An image's name gives its expression label: joy.png is the joy expression, and with "Allow multiple images per expression" on, joy-1.webp is a second image for it. There are 28 standard labels, and custom labels can be added.

A character's images are found by its display name, and the folders in SillyTavern's characters/<name>/ are read as they are. Two characters with the same name can be told apart with a folder override. Costumes are subfolders of a character's folder.

The settings also choose the image width, whether the picture appears on the left or right of the chat, a default expression shown when no label matches, and whether to hide the picture when there is no image.

## Choosing the expression

With Manual / scripts, the default, the expression changes only when an image is clicked or a command sets it. With Main API, after each of the character's replies a separate request to the chat's connection classifies the latest message, which costs an extra API call each time. The classifier prompt can be edited; {{labels}} in it is replaced with the list of expressions.

## Commands

/expression-set <label>, or /emote, sets the expression; with type=sprite it picks an image by file name instead, and /expression-set #reset clears it. /expression-list lists the labels, /expression-classify <text> classifies a text, and /costume <subfolder> switches to a costume. Scripts can change expressions with these commands.
