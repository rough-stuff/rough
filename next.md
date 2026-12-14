# Rough.jS next major release plans

Here are some notes, thoughts, ideas on what we can add to Rough to take it up one level. 

Rough tries to emulate hand-drawn style to draw shape primitives in both Canvas and SVG. The iedea is that if the basic primitives are in place, then more complext shapes can be achieved. 

A typical Rough shape has an optional background and an optional outline. Backgrounds could be solid, hatched, cross-hacthec, or zig-zag. The outline is drawn later so as to always be on top of the background. Based on how rough the image is, it is okay for the fill to leak the outline or not exactly match the edges. 

There are a bunch of parameters to control the rendering. The central one is the `roughness` value which describes how accurate the shape would be. A zero roughness should be the same as, as if drawn on native canvas - no hand-drawn styles. There are other parameters as well such as bowing, etc, which I am very temted to get rid of in this next major release. If needed these could be calculated as a function of the shape being drawn, the size of the shape, and the roughness value. 

## Things I'd like to improve

- Simplify the set of properties that could be configured, e.g. see the note above about bowing, and other properties. ROughness being the key

- Update the current shape design, for example how the circles/ellipses are drawn with a bit notch or an over lap as if it's hand drawn. I would like this to feel more natural - sometimes the circle may not close but maybe a property ensures it always closes. (See the current ellipse impleentation)

- Line rendering has some some sort of vague logic of changing roughness and bowsing based on the length of the line. this could be improved. 

- Fill algorithms should be optimized for performance.  I want to research and search the web to come up with better algorithms if needed. 

- zigzag fill just joins 2 hachure angles, but could use a proper zig-zag implementation 

- Overall, i would like to do an analysic of performance on canvas and SVG. and try to improve it. 

- Improve the data structure that stores the drawing

## New ideas

Following are a bunch of new features I wang to add

### Rendering Styles

There is only one rendering style at the moment. Each style would have its own way to render a line, curve, etc. This style not only affects the outline, but the fill as well. 

New rendering styles:

**Normal**: This is the style as if there is no roughness (0). Maps to native primitives. 

**Default**: This correspondds to the current rendering

**Inked**: This styles emulates hand-drawn style with presure sensistive markers. Used in many advanced drawing apps. Something like https://github.com/steveruizok/perfect-freehand and https://github.com/tldraw/tldraw But we dont need to copy their code, but the core concept. The extra parameter would be the `roughness` factor. Come up with ways how the `roughness` value will impact the strokes in this style. 

**xkcd**: I am not sure about the name. But this is to emulate xkcd comics like rendering of shapes - a rough wavy and shakey line. The current default implementation has a similar approach but not as shapey and it uses multiple lines to give a sketch look. This style is more truer to the xkcs style of comics. `roughness` will also be used. 

ALl these styles could be used for filling as well. I can imagine someone even selecting a sifferent style for filling vs the outline. By default a shape should have the same style for both outline and fill. 

#### Optional:

It would be nice to create a pluggable system for rendering so that others can create their own rendering style. 


### Fill styles

I would like to keep the core set of fill styles we have. and have the different rendering styles render the shapes needed to achieve the fill. 

I would like to be able to create a pluggable system to add a new fill style - it does not actually render but creates the shapes and positions, etc needed to do the fill. Imagine if filling with "dots" a dots filler would create a set of random circles positioned within the path/shape, how the circle is rendered is defined by the fill properties of the renderer 

I would also like to improve the current fill algorithms. Make them more efficient and more robust. 

Also implement proper eve-odd filling where applicable. 

### 3D shadow effct 

I would like to implement a 3D effect to a shape that kinda works like the principle of a drop-shadow. See `pie1.jpg` and `pie2.jpg` in the `idea-samples` folder as an inspiraton. Parameteres could control the height of the 3d extension and maybethe angle of how it projects. 

A shdadow fill could be use to fill this 3d extesion to the shape.

### Utilities

I want utilities availble so users could get some details about a shape - the main example I could think of is to get the exact containing box of a shape - with roughness and now a 3d shadow effect - it would not be easy. 

### Bonus Feature: HTML Canavas API

Create an object that supports the excact same api as HTML CannvasConext2d object but it draws rough shapes. So people could edit the existing canvas code with just one line - use the rough one and rest of the canvas code stays the same. 

This wont be the main way to use the library but a helper class also avaialble as part of the library. 

## Backwards compatability

It's okay to not be backwards compatible. Maybe have a helpful utility script that could turn an old drawing object into a new one.

## Testing and Benchmarks 

Have to come up with a good testing strategy which is hard when you are dealing with visual shapes with randomness. 
Benchmarks for rendering speeds would be nice. 

## Docs and Examples

Create an ample amount of examples/demo - not necessarily for publishing, but for visual analysis by human devs to see how the effect feels and appears. 
Most examples/demos should have controls to change the parameters to affect the drawing. 
Do not use any frameworks to create these. 

## Coding Agents

How can people easily tell their coding agents to use this. Should we create a skill for it? Maybe a comprehensive well-worded examples in the docs? 

## Coding style

I want to keep simple clean interfaces. 