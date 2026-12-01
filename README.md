# GridSpeak

The purpose of the game is to maximize the bit rate achievable by a human player. 

Its called GridSpeak. To play the game - a player must click on a highlighted square on a 35*35 grid alongside speaking out loud a number between 0-9 visible on the highlighted square. This way - the game is able to ellicit two input modalities from the player without added extra effort per trial.

# Playing the game

Play the game online @ [GridSpeak](https://science.nisch.al). 

1. Find the lime square
2. Speak the number as you click. See 0? Say “zero” out loud as you click or tap that square.
3. You can play a 60 second practice or final round.


# Running locally
`./run.sh` opens the frontend on localhost. Connects to the hosted backend with GEMINI API KEY.

`./run.sh --local` uses your own GEMINI_API_KEY


# Motivations & Development Process

![](image.png)

The value function is extremely clear. High N impacts the value per trail, but scales logarithmically. Thus its only valuable to maximize it until it does not over-burden the player with more time spent per trail or increase the chances of a error. 

The second lever is how fast and accurate the game can make each trail. This can be done via a combination of several techniques -
1. Input modalities
2. Clever interaction design 
3. Making the game for immersive/ fun

A lot of current attempts at building such a game explore one or several of these techniques. Typical examples like typing alphabets as they show up on a screen leverage the familiar keyboard input modality but only maximise score for a fraction of population who are fast typers. Other attempts make it an immersive game like experience where the player gets a more fun reward for doing right trials. Webgrid by Neuralink maximises N beacause of grid-based layout but leaves bit-rate gains on the table by using just one input modality (touch/mouse).

I have not found examples that use leverage innate multi-sensory coordinations that humans are naturally good at (like driving while speaking with co-passengers) or doing mettings while actively taking notes.

Speech is also one of the fastest way to communicate human thought to computers - as marked by the remarkable growth of products like WisprFlow of which I am an avid user. 

I wanted to combine the power of touch/type along with speech and take a classic webgrid beyond its normal baseline by doing an intuitive extension of it. 

I started with a 35*35 grid - because it was big enough to be played on a 14-16" laptop which most audience attempting this game would have and will find it comfortable grid size. 

Since word-level targets were prohibited by the assignment, by design, I initially experimented with sampling between all 26 alphabets and characters between 0 and 9 and decoding them using a decision model, which is like the Gemini Decisions API. In my benchmarks Gemini was disproportionately worse at single-alphabet decision making and confidence thresholds. It was actually pretty good, around 95% accurate at decoding numbers, so I eventually decided to only sample between numbers 0 and 9 when displaying an alphabet to be spoken by the player.

Your hand picks one of 1,225 squares on a 35 × 35 grid. While you aim, your voice adds one of ten digits. Together they identify one of **12,250 equally likely targets**, sampled independently with replacement. Both the square and the digit must match. Gemini grades each speech clip in the background.

A next step of the project is to post-train an open-source audio decision model with character-level data and appropriate confidence thresholds on character-level audio data (kind of like alphabet MNIST dataset) in order to improve that and increase the n even more. By doing this we could increase the bit rate by from 10.26 for 35*35 choices to 13.58 for 35*35*10 without hardly adding any more cognitive effort on a large share of human population. 

The final score is `log₂(N − 1) × max(hits − errors, 0) / 60` bits/s. Pointing alone earns **10.26 bits per net hit**. With speech, that rises to **13.58**. In one minute, **46 net hits** using both inputs beat **60 net hits** with pointing alone
